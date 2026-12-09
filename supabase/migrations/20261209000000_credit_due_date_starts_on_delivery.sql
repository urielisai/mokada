-- Migration: Credit period starts on the delivery date (not on order creation or credit approval)

-- 1. Update trigger function so due_date is calculated when the order is DELIVERED
--    using the delivery receipt timestamp (in America/Mexico_City local date) + credit_term_days.
CREATE OR REPLACE FUNCTION public.handle_sales_order_credit_approval()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_delivery_ts timestamptz;
  v_delivery_date date;
BEGIN
  IF NEW.payment_type = 'CREDITO' THEN
    -- Record credit approval timestamp without starting the due_date countdown yet
    IF (TG_OP = 'INSERT' AND NEW.credit_approval_status = 'APPROVED')
       OR (TG_OP = 'UPDATE' AND OLD.credit_approval_status IS DISTINCT FROM 'APPROVED' AND NEW.credit_approval_status = 'APPROVED') THEN
      NEW.credit_approved_at := COALESCE(NEW.credit_approved_at, now());
    END IF;

    -- Start the credit period only when the order is DELIVERED
    IF NEW.status = 'DELIVERED'
       AND NEW.credit_approval_status = 'APPROVED'
       AND NEW.credit_term_days IS NOT NULL THEN
      IF TG_OP = 'INSERT'
         OR OLD.status IS DISTINCT FROM 'DELIVERED'
         OR NEW.due_date IS NULL THEN
        SELECT r.received_at
          INTO v_delivery_ts
        FROM public.order_delivery_receipts r
        WHERE r.order_id = NEW.id;

        v_delivery_date := (COALESCE(v_delivery_ts, now()) AT TIME ZONE 'America/Mexico_City')::date;
        NEW.due_date := v_delivery_date + NEW.credit_term_days;
      END IF;
    ELSIF NEW.status IS DISTINCT FROM 'DELIVERED' THEN
      -- Before delivery (or if cancelled), credit due date has not started
      NEW.due_date := NULL;
    END IF;
  ELSE
    NEW.credit_approval_status := 'NOT_REQUESTED';
    NEW.credit_term_days := NULL;
    NEW.due_date := NULL;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_handle_sales_order_credit_approval ON public.sales_orders;

CREATE TRIGGER trg_handle_sales_order_credit_approval
BEFORE INSERT OR UPDATE ON public.sales_orders
FOR EACH ROW
EXECUTE FUNCTION public.handle_sales_order_credit_approval();

-- 2. Backfill existing credit orders:
--    a) Clear premature due_date on credit orders that have NOT been delivered yet
UPDATE public.sales_orders
SET due_date = NULL
WHERE payment_type = 'CREDITO'
  AND status <> 'DELIVERED'
  AND due_date IS NOT NULL;

--    b) Recalculate due_date from actual delivery date for already-delivered credit orders that have a receipt
UPDATE public.sales_orders o
SET due_date = (r.received_at AT TIME ZONE 'America/Mexico_City')::date + o.credit_term_days
FROM public.order_delivery_receipts r
WHERE r.order_id = o.id
  AND o.payment_type = 'CREDITO'
  AND o.status = 'DELIVERED'
  AND o.credit_approval_status = 'APPROVED'
  AND o.credit_term_days IS NOT NULL;
