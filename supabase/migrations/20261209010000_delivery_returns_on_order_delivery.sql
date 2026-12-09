-- Migration: Support partial/item returns at delivery time (good-condition merchandise returned to stock)
-- Adjusts sales_order_items, recalculates sales_orders.total_amount, reintegrates saleable inventory (RETURN_IN),
-- keeps an immutable audit log in sales_order_delivery_returns, and integrates with confirm_order_delivery.

-- 1. Audit table for products returned at delivery
CREATE TABLE IF NOT EXISTS public.sales_order_delivery_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.sales_orders(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id),
  returned_quantity integer NOT NULL CHECK (returned_quantity > 0),
  unit_price numeric(15, 2) NOT NULL CHECK (unit_price >= 0),
  returned_subtotal numeric(15, 2) NOT NULL CHECK (returned_subtotal >= 0),
  reason text CHECK (reason IS NULL OR length(reason) <= 1000),
  recorded_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sales_order_delivery_returns_order
  ON public.sales_order_delivery_returns (order_id);

ALTER TABLE public.sales_order_delivery_returns ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS delivery_returns_visible ON public.sales_order_delivery_returns;
CREATE POLICY delivery_returns_visible ON public.sales_order_delivery_returns
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.sales_orders o WHERE o.id = order_id));

REVOKE ALL ON public.sales_order_delivery_returns FROM anon, authenticated;
GRANT SELECT ON public.sales_order_delivery_returns TO authenticated;

DO $$
BEGIN
  BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.sales_order_delivery_returns;
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
END $$;

-- 2. Allow our SECURITY DEFINER delivery-return RPC (running as postgres/service_role with local flag)
--    to reduce or remove items on SHIPPED/DELIVERED orders while keeping direct user edits blocked.
CREATE OR REPLACE FUNCTION public.guard_priced_order_item()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.sales_orders;
  v_price numeric;
  v_staff boolean;
BEGIN
  IF current_setting('mokada.allow_delivery_return_edit', true) = '1'
     AND current_user IN ('postgres', 'service_role', 'supabase_admin') THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO v_order
  FROM public.sales_orders
  WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.order_id ELSE NEW.order_id END
  FOR UPDATE;

  IF v_order.inventory_posted_at IS NOT NULL OR v_order.status IN ('SHIPPED', 'DELIVERED', 'CANCELLED') THEN
    RAISE EXCEPTION 'El pedido ya no permite modificar productos';
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.user_profiles
    WHERE auth_user_id = auth.uid() AND is_active AND user_type IN ('ADMIN', 'AGENT')
  ) INTO v_staff;

  IF TG_OP = 'UPDATE' AND NEW.order_id <> OLD.order_id THEN
    RAISE EXCEPTION 'No se puede cambiar el pedido de un producto';
  END IF;

  IF NEW.quantity <= 0
     OR NEW.quantity::text IN ('NaN', 'Infinity', '-Infinity')
     OR NEW.discount_percent IS NULL
     OR NEW.discount_percent::text IN ('NaN', 'Infinity', '-Infinity')
     OR NEW.discount_percent NOT BETWEEN 0 AND 100 THEN
    RAISE EXCEPTION 'Cantidad o descuento inválido';
  END IF;

  IF TG_OP = 'INSERT' OR NEW.product_id IS DISTINCT FROM OLD.product_id THEN
    IF (SELECT item_type FROM public.products WHERE id = NEW.product_id) IS DISTINCT FROM 'SALE' THEN
      RAISE EXCEPTION 'Solo se pueden vender claves de venta';
    END IF;
    IF v_order.price_list_id IS NOT NULL THEN
      SELECT pp.amount INTO v_price
      FROM public.product_prices pp
      JOIN public.price_lists pl ON pl.id = pp.price_list_id
      WHERE pp.product_id = NEW.product_id
        AND pp.price_list_id = v_order.price_list_id
        AND pl.is_active
        AND pp.valid_to IS NULL
        AND pp.valid_from <= now();
      IF v_price IS NULL THEN RAISE EXCEPTION 'Producto sin precio en la lista seleccionada'; END IF;
    ELSE
      SELECT pp.amount INTO v_price
      FROM public.product_prices pp
      JOIN public.price_lists pl ON pl.id = pp.price_list_id
      WHERE pp.product_id = NEW.product_id
        AND pl.code = 'PUBLIC'
        AND pl.is_active
        AND pp.valid_to IS NULL
        AND pp.valid_from <= now();
      IF v_price IS NULL THEN RAISE EXCEPTION 'Producto sin precio público de venta'; END IF;
    END IF;
    NEW.list_unit_price := v_price;
  ELSE
    NEW.list_unit_price := OLD.list_unit_price;
  END IF;

  IF NOT v_staff AND (NEW.discount_percent <> 0 OR (TG_OP = 'UPDATE' AND NEW.discount_percent IS DISTINCT FROM OLD.discount_percent)) THEN
    RAISE EXCEPTION 'Solo el agente o administrador puede acordar descuentos';
  END IF;

  IF NEW.discount_percent > 0 AND NULLIF(btrim(NEW.discount_reason), '') IS NULL THEN
    RAISE EXCEPTION 'Captura el motivo del descuento';
  END IF;

  IF TG_OP = 'INSERT'
     OR NEW.discount_percent IS DISTINCT FROM OLD.discount_percent
     OR NEW.discount_reason IS DISTINCT FROM OLD.discount_reason THEN
    NEW.price_adjusted_by := CASE WHEN NEW.discount_percent > 0 THEN auth.uid() END;
  ELSE
    NEW.price_adjusted_by := OLD.price_adjusted_by;
  END IF;

  NEW.unit_price := round(NEW.list_unit_price * (1 - NEW.discount_percent / 100), 2);
  RETURN NEW;
END;
$$;

-- 3. RPC to register returned items at delivery (works on SHIPPED or DELIVERED orders)
CREATE OR REPLACE FUNCTION public.register_delivery_returns(
  p_order_id uuid,
  p_items jsonb,
  p_reason text DEFAULT NULL
)
RETURNS public.sales_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.sales_orders;
  v_user_type public.user_profile_type;
  v_req record;
  v_item public.sales_order_items;
  v_cost public.sales_item_costs;
  v_warranty_used integer;
  v_warranty_any integer;
  v_invoiced_used integer;
  v_total_remaining_qty integer;
  v_new_total numeric(15, 2);
  v_return_id uuid;
  v_clean_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_returned_units integer := 0;
  v_returned_amount numeric(15, 2) := 0;
  v_result public.sales_orders;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Inicia sesión para registrar devoluciones en entrega';
  END IF;

  SELECT user_type INTO v_user_type
  FROM public.user_profiles
  WHERE auth_user_id = auth.uid() AND is_active = true;

  IF v_user_type IS NULL OR v_user_type NOT IN ('ADMIN', 'AGENT') THEN
    RAISE EXCEPTION 'Solo el personal activo puede registrar devoluciones en entrega';
  END IF;

  IF v_clean_reason IS NOT NULL AND length(v_clean_reason) > 1000 THEN
    RAISE EXCEPTION 'El motivo admite hasta 1000 caracteres';
  END IF;

  SELECT * INTO v_order
  FROM public.sales_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido no encontrado';
  END IF;

  IF v_user_type = 'AGENT' AND NOT public.current_agent_can_access_order(v_order.customer_id, v_order.branch_id) THEN
    RAISE EXCEPTION 'No tienes permiso para modificar pedidos fuera de tu ruta';
  END IF;

  IF v_order.status NOT IN ('SHIPPED', 'DELIVERED') THEN
    RAISE EXCEPTION 'Solo se pueden registrar devoluciones en entrega para pedidos enviados o entregados';
  END IF;

  IF v_order.warranty_return_id IS NOT NULL THEN
    RAISE EXCEPTION 'No se pueden registrar devoluciones en entrega sobre pedidos de reposición por garantía';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Selecciona al menos un producto a devolver';
  END IF;

  -- Reject duplicate item_ids or invalid quantities
  IF (SELECT count(*) FROM jsonb_to_recordset(p_items) AS x(item_id uuid, return_quantity integer))
     <> (SELECT count(DISTINCT item_id) FROM jsonb_to_recordset(p_items) AS x(item_id uuid, return_quantity integer)) THEN
    RAISE EXCEPTION 'Agrupa los productos repetidos en una sola partida';
  END IF;

  -- Lock all order items deterministically
  PERFORM 1 FROM public.sales_order_items WHERE order_id = p_order_id ORDER BY id FOR UPDATE;

  -- Validate every requested return item before modifying anything
  FOR v_req IN
    SELECT item_id, return_quantity
    FROM jsonb_to_recordset(p_items) AS x(item_id uuid, return_quantity integer)
  LOOP
    IF v_req.item_id IS NULL OR v_req.return_quantity IS NULL OR v_req.return_quantity <= 0 THEN
      RAISE EXCEPTION 'Captura una cantidad válida a devolver';
    END IF;

    SELECT * INTO v_item
    FROM public.sales_order_items
    WHERE id = v_req.item_id AND order_id = p_order_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Uno de los productos seleccionados no pertenece a este pedido';
    END IF;

    IF v_req.return_quantity > v_item.quantity THEN
      RAISE EXCEPTION 'No puedes devolver más piezas (%) de las que tiene el pedido (%)', v_req.return_quantity, v_item.quantity;
    END IF;

    -- Guard against existing warranty claims on this item
    SELECT
      COALESCE(SUM(quantity) FILTER (WHERE status <> 'REJECTED'), 0),
      COUNT(*)
    INTO v_warranty_used, v_warranty_any
    FROM public.sales_order_returns
    WHERE item_id = v_item.id;

    IF (v_item.quantity - v_req.return_quantity) < v_warranty_used THEN
      RAISE EXCEPTION 'No puedes devolver estas piezas porque ya tienen garantías registradas';
    END IF;

    IF (v_item.quantity - v_req.return_quantity) = 0 AND v_warranty_any > 0 THEN
      RAISE EXCEPTION 'No se puede eliminar un producto que tiene historial de garantías registradas';
    END IF;

    -- Guard against existing non-cancelled invoice requests on this item
    SELECT COALESCE(SUM(iri.quantity), 0)
    INTO v_invoiced_used
    FROM public.sales_order_invoice_request_items iri
    JOIN public.sales_order_invoice_requests ir ON ir.id = iri.invoice_request_id
    WHERE iri.order_item_id = v_item.id
      AND ir.status <> 'CANCELLED';

    IF (v_item.quantity - v_req.return_quantity) < v_invoiced_used THEN
      RAISE EXCEPTION 'No puedes devolver estas piezas porque ya están incluidas en una solicitud de factura';
    END IF;
  END LOOP;

  -- Check remaining units and resulting total across the whole order
  SELECT
    COALESCE(SUM(i.quantity - COALESCE(r.return_quantity, 0)), 0),
    COALESCE(SUM(round((i.quantity - COALESCE(r.return_quantity, 0)) * i.unit_price, 2)), 0)
  INTO v_total_remaining_qty, v_new_total
  FROM public.sales_order_items i
  LEFT JOIN jsonb_to_recordset(p_items) AS r(item_id uuid, return_quantity integer)
    ON r.item_id = i.id
  WHERE i.order_id = p_order_id;

  IF v_total_remaining_qty <= 0 THEN
    RAISE EXCEPTION 'Si el cliente devuelve todos los productos, usa "Cancelar y reintegrar" para cancelar el pedido completo.';
  END IF;

  IF v_new_total + COALESCE(v_order.shipping_cost, 0) < COALESCE(v_order.amount_paid, 0) - 0.01 THEN
    RAISE EXCEPTION 'El nuevo total del pedido ($%) sería menor al monto ya pagado ($%). Revisa los pagos antes de aplicar esta devolución.',
      to_char(v_new_total + COALESCE(v_order.shipping_cost, 0), 'FM999999990.00'),
      to_char(COALESCE(v_order.amount_paid, 0), 'FM999999990.00');
  END IF;

  -- Apply adjustments atomically
  PERFORM set_config('mokada.allow_delivery_return_edit', '1', true);

  FOR v_req IN
    SELECT item_id, return_quantity
    FROM jsonb_to_recordset(p_items) AS x(item_id uuid, return_quantity integer)
    ORDER BY item_id
  LOOP
    SELECT * INTO v_item
    FROM public.sales_order_items
    WHERE id = v_req.item_id AND order_id = p_order_id;

    SELECT * INTO v_cost
    FROM public.sales_item_costs
    WHERE item_id = v_item.id;

    INSERT INTO public.sales_order_delivery_returns (
      order_id,
      product_id,
      returned_quantity,
      unit_price,
      returned_subtotal,
      reason,
      recorded_by
    ) VALUES (
      p_order_id,
      v_item.product_id,
      v_req.return_quantity,
      v_item.unit_price,
      round(v_req.return_quantity * v_item.unit_price, 2),
      v_clean_reason,
      auth.uid()
    )
    RETURNING id INTO v_return_id;

    v_returned_units := v_returned_units + v_req.return_quantity;
    v_returned_amount := v_returned_amount + round(v_req.return_quantity * v_item.unit_price, 2);

    -- Reintegrate returned units back into saleable warehouse inventory
    IF v_order.inventory_posted_at IS NOT NULL AND v_order.warehouse_id IS NOT NULL THEN
      INSERT INTO public.inventory_movements (
        product_id,
        warehouse_id,
        movement_type,
        quantity,
        unit_cost,
        original_unit_cost,
        reference_type,
        reference_id,
        notes,
        created_by
      ) VALUES (
        v_item.product_id,
        v_order.warehouse_id,
        'RETURN_IN',
        v_req.return_quantity,
        v_cost.unit_cost,
        v_cost.original_unit_cost,
        'delivery_return',
        v_return_id,
        COALESCE(v_clean_reason, 'Devolución en entrega del pedido #' || upper(split_part(p_order_id::text, '-', 1))),
        auth.uid()
      );
    END IF;

    -- Update item quantity or delete item completely if all units were returned
    IF v_item.quantity > v_req.return_quantity THEN
      UPDATE public.sales_order_items
      SET quantity = v_item.quantity - v_req.return_quantity
      WHERE id = v_item.id;
    ELSE
      DELETE FROM public.sales_item_costs WHERE item_id = v_item.id;
      DELETE FROM public.sales_order_items WHERE id = v_item.id;
    END IF;
  END LOOP;

  PERFORM set_config('mokada.allow_delivery_return_edit', '0', true);

  -- Notify active admins when an agent registers a delivery return
  IF v_user_type = 'AGENT' THEN
    INSERT INTO public.notifications (
      recipient_id,
      title,
      body,
      entity_type,
      entity_id,
      target_path,
      event_key,
      created_by
    )
    SELECT
      u.auth_user_id,
      'Devolución en entrega registrada',
      left(
        'Pedido #' || upper(split_part(p_order_id::text, '-', 1))
        || ': se devolvieron ' || v_returned_units || ' pieza(s) por $'
        || to_char(v_returned_amount, 'FM999999990.00')
        || ' y se reintegraron al inventario.'
        || CASE WHEN v_clean_reason IS NOT NULL THEN ' Motivo: ' || v_clean_reason ELSE '' END,
        2000
      ),
      'sales_orders',
      p_order_id::text,
      '/orders/' || p_order_id::text,
      'delivery-return:' || p_order_id::text || ':' || v_return_id::text,
      auth.uid()
    FROM public.user_profiles u
    WHERE u.is_active = true AND u.user_type = 'ADMIN'
    ON CONFLICT (recipient_id, event_key) DO NOTHING;
  END IF;

  SELECT * INTO v_result FROM public.sales_orders WHERE id = p_order_id;
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.register_delivery_returns(uuid, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_delivery_returns(uuid, jsonb, text) TO authenticated;

-- 4. Enhance confirm_order_delivery so delivery returns can be recorded atomically with signature
DROP FUNCTION IF EXISTS public.confirm_order_delivery(uuid, text, text);

CREATE OR REPLACE FUNCTION public.confirm_order_delivery(
  p_order_id uuid,
  p_signed_by_name text,
  p_signature_path text,
  p_returned_items jsonb DEFAULT NULL,
  p_return_reason text DEFAULT NULL
)
RETURNS public.sales_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.sales_orders;
  v_name text := trim(p_signed_by_name);
  v_result public.sales_orders;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.user_profiles
    WHERE auth_user_id = auth.uid() AND is_active AND user_type IN ('ADMIN', 'AGENT')
  ) THEN
    RAISE EXCEPTION 'Solo el personal activo puede confirmar entregas';
  END IF;

  SELECT * INTO v_order FROM public.sales_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR v_order.status <> 'SHIPPED' THEN
    RAISE EXCEPTION 'Solo se puede confirmar un pedido enviado';
  END IF;

  IF v_name IS NULL OR length(v_name) NOT BETWEEN 2 AND 120 THEN
    RAISE EXCEPTION 'Captura el nombre de quien recibe';
  END IF;

  IF p_signature_path IS NULL
     OR p_signature_path NOT LIKE auth.uid()::text || '/' || p_order_id::text || '/%'
     OR p_signature_path NOT LIKE '%.png'
     OR NOT EXISTS (
       SELECT 1 FROM storage.objects
       WHERE bucket_id = 'delivery-signatures' AND name = p_signature_path
     ) THEN
    RAISE EXCEPTION 'Captura una firma válida para este pedido';
  END IF;

  -- If the customer returned some items at delivery, apply them atomically first
  IF p_returned_items IS NOT NULL
     AND jsonb_typeof(p_returned_items) = 'array'
     AND jsonb_array_length(p_returned_items) > 0 THEN
    PERFORM public.register_delivery_returns(p_order_id, p_returned_items, p_return_reason);
  END IF;

  INSERT INTO public.order_delivery_receipts (order_id, signed_by_name, signature_path, recorded_by)
  VALUES (p_order_id, v_name, p_signature_path, auth.uid());

  UPDATE public.sales_orders
  SET status = 'DELIVERED'
  WHERE id = p_order_id
  RETURNING * INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_order_delivery(uuid, text, text, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_order_delivery(uuid, text, text, jsonb, text) TO authenticated;
