import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCartStore } from '../../catalog/store/useCartStore';
import { useAuth } from '../../auth/context/useAuth';
import { useRouteScope } from '../../route-operations/hooks/useRouteScope';
import { ordersService } from '../services/orders.service';
import { customersService, type CustomerBranch } from '../../customers/services/customers.service';
import { ShoppingCart, CheckCircle2, ChevronRight, Loader2, ArrowLeft } from 'lucide-react';
import toast from 'react-hot-toast';
import { AsyncSearchSelect } from '../../../components/ui/AsyncSearchSelect';

import { useQuery } from '@tanstack/react-query';
import { useWarehouses } from '../../inventory/hooks/useInventory';
import { configService } from '../../configuration/services/config.service';
import { supabase } from '../../../lib/supabase/client';
import { CreditSelector } from '../components/CreditSelector';

export const CheckoutPage = () => {
  const { items, clearCart } = useCartStore();
  const { profile, isAdmin } = useAuth();
  const { allowedRouteIds, matchesRoute, isLoading: isLoadingRouteScope } = useRouteScope();
  const navigate = useNavigate();
  const isStaff = isAdmin || profile?.user_type === 'AGENT';
  const { data: warehouses } = useWarehouses();
  const { data: priceLists } = useQuery({ queryKey: ['price-lists'], queryFn: configService.getPriceLists, enabled: isStaff });
  const [warehouseId, setWarehouseId] = useState('');
  const [priceListId, setPriceListId] = useState('');
  const [warrantyId,setWarrantyId]=useState(()=>isAdmin ? sessionStorage.getItem('warranty-return-id') || '' : '');
  const warranties=useQuery({queryKey:['available-warranties'],enabled:isAdmin,queryFn:async()=>{
    const rows:any[]=[];
    for(let from=0;;from+=500){
      const {data,error}=await (supabase as any).from('sales_order_returns').select('*, source_order:sales_orders!sales_order_returns_order_id_fkey(customer_id,branch_id,warehouse_id,customer_branches(route_id)), replacements:sales_orders!sales_orders_warranty_return_id_fkey(id,status), item:sales_order_items!sales_order_returns_item_id_fkey(product_id,products(name,code))').eq('status','APPROVED').order('created_at',{ascending:false}).order('id').range(from,from+499);
      if(error)throw error;rows.push(...data);if(data.length<500)break;
    }
    return rows.filter(r=>!(Array.isArray(r.replacements)?r.replacements:(r.replacements?[r.replacements]:[])).some((o:any)=>o.status!=='CANCELLED'));
  }});
  const filteredWarranties = (warranties.data || []).filter((r: any) => {
    const branch = Array.isArray(r.source_order?.customer_branches)
      ? r.source_order?.customer_branches[0]
      : r.source_order?.customer_branches;
    return matchesRoute(branch?.route_id);
  });
  const warranty=filteredWarranties.find((r: any)=>r.id===warrantyId);
  const { data: listPrices, isFetching: loadingPrices, error: priceError } = useQuery({
    queryKey: ['checkout-prices', priceListId, items.map(i => i.product_id)],
    enabled: isStaff && !!priceListId && items.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase.from('product_prices').select('product_id, amount')
        .eq('price_list_id', priceListId).is('valid_to', null).lte('valid_from', new Date().toISOString()).in('product_id', items.map(i => i.product_id));
      if (error) throw error;
      return data;
    }
  });
  const [discounts, setDiscounts] = useState<Record<string, {percent: string; reason: string}>>({});
  const pricedItems = items.map(i => {
    const listPrice = isStaff ? listPrices?.find(p => p.product_id === i.product_id)?.amount ?? null : i.price;
    const percent = isStaff ? Number(discounts[i.product_id]?.percent || 0) : 0;
    return {...i, listPrice, discount_percent: percent, discount_reason: discounts[i.product_id]?.reason || '', price: listPrice == null ? null : Math.round(listPrice*(1-percent/100)*100)/100};
  });
  const missingPrices = pricedItems.some(i => i.price == null);
  const orderTotal = pricedItems.reduce((sum, i) => sum + (i.price ?? 0) * i.quantity, 0);

  const [isSearchingCustomers, setIsSearchingCustomers] = useState(false);
  const [customerOptions, setCustomerOptions] = useState<{value: string, label: string, description: string}[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [requiresInvoice, setRequiresInvoice] = useState(false);
  useEffect(() => { setRequiresInvoice(false); }, [selectedCustomerId]);
  
  const [branches, setBranches] = useState<CustomerBranch[]>([]);
  const [selectedBranchId, setSelectedBranchId] = useState<string>('');
  useEffect(()=>{
    if(warranty){setSelectedCustomerId(warranty.source_order.customer_id);setWarehouseId(warranty.source_order.warehouse_id || '');}
  },[warranty]);
  useEffect(()=>{
    if(warranty && branches.some(b=>b.id===warranty.source_order.branch_id))setSelectedBranchId(warranty.source_order.branch_id);
  },[branches,warranty]);
  
  const [paymentType, setPaymentType] = useState<'CONTADO' | 'CREDITO'>('CONTADO');
  const [creditTerm, setCreditTerm] = useState<8 | 15 | 21>(15);

  const [isLoading, setIsLoading] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);

  // Auto-select warehouse and price list
  useEffect(() => {
    if (warehouses && !warehouseId && !warrantyId) {
      const secondary = warehouses.find(w => w.is_active && w.name.toLowerCase().includes('secundario'));
      if (secondary) {
        setWarehouseId(secondary.id);
      } else {
        const salesWarehouses = warehouses.filter(w => w.is_active && w.warehouse_role === 'SALES');
        if (salesWarehouses.length > 0) {
          setWarehouseId(salesWarehouses[0].id);
        }
      }
    }
  }, [warehouses, warehouseId, warrantyId]);

  useEffect(() => {
    if (priceLists && !priceListId) {
      const publicList = priceLists.find(p => p.is_active && (p.code === 'PUBLIC' || p.name.toLowerCase().includes('público') || p.name.toLowerCase().includes('publico')));
      if (publicList) {
        setPriceListId(publicList.id);
      } else {
        const activeLists = priceLists.filter(p => p.is_active);
        if (activeLists.length > 0) {
          setPriceListId(activeLists[0].id);
        }
      }
    }
  }, [priceLists, priceListId]);

  const handleSearchCustomers = useCallback(async (query: string) => {
    if ((isAdmin || profile?.user_type === 'AGENT') && isLoadingRouteScope) {
      return;
    }
    setIsSearchingCustomers(true);
    try {
      const data = await customersService.getCustomers({
        search: query,
        routeIds: isAdmin || profile?.user_type === 'AGENT' ? allowedRouteIds : undefined,
      });
      const scopedCustomers = (isAdmin || profile?.user_type === 'AGENT')
        ? data.filter(c => matchesRoute(c.main_branch_route_id) && c.is_active)
        : data;
      setCustomerOptions(scopedCustomers.map(c => ({
        value: c.id,
        label: c.name,
        description: [c.main_branch_route_name, c.email].filter(Boolean).join(' · ')
      })));
      setSelectedCustomerId(current => {
        if (!current) return '';
        const stillAllowed = scopedCustomers.some(c => c.id === current);
        if (!stillAllowed && !query.trim()) return '';
        return current;
      });
    } catch (error) {
      console.error('Error loading customers:', error);
    } finally {
      setIsSearchingCustomers(false);
    }
  }, [allowedRouteIds, isAdmin, isLoadingRouteScope, matchesRoute, profile?.user_type]);

  // Initialize customers for agents / refresh when active route changes
  useEffect(() => {
    if (isAdmin || profile?.user_type === 'AGENT') {
      if (!isLoadingRouteScope) {
        void handleSearchCustomers('');
      }
    } else {
      const fetchMyCustomerId = async () => {
        try {
          const data = await customersService.getCustomers({ search: '' }); 
          if (data && data.length > 0) {
            setSelectedCustomerId(data[0].id);
          }
        } catch (error) {
          console.error(error);
        }
      };
      fetchMyCustomerId();
    }
  }, [handleSearchCustomers, isAdmin, isLoadingRouteScope, profile]);

  useEffect(() => {
    if (selectedCustomerId) {
      const loadBranches = async () => {
        try {
          const data = await customersService.getBranches(selectedCustomerId);
          const scopedBranches = (isAdmin || profile?.user_type === 'AGENT')
            ? data.filter(b => b.is_active && matchesRoute(b.route_id))
            : data.filter(b => b.is_active);
          setBranches(scopedBranches);
          if (scopedBranches.length === 1) {
            setSelectedBranchId(scopedBranches[0].id);
          } else {
            const mainBranch = scopedBranches.find(b => b.is_main);
            setSelectedBranchId(mainBranch ? mainBranch.id : '');
          }
        } catch (error) {
          console.error('Error loading branches:', error);
          toast.error('Error al cargar sucursales');
        }
      };
      loadBranches();
    } else {
      setBranches([]);
      setSelectedBranchId('');
    }
  }, [selectedCustomerId, isAdmin, profile?.user_type, matchesRoute]);

  if (items.length === 0 && !isSuccess) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[50vh] text-center space-y-4">
        <ShoppingCart className="w-16 h-16 text-gray-200 stroke-[1]" />
        <h2 className="text-xl font-bold text-ink">Tu carrito está vacío</h2>
        <button 
          onClick={() => navigate('/catalog/products')}
          className="text-accent font-medium hover:underline"
        >
          Volver al catálogo
        </button>
      </div>
    );
  }

  const handleConfirmOrder = async () => {
    if(warrantyId && (!isAdmin || !warranty || items.some(i=>i.product_id!==warranty.item.product_id) || items.reduce((sum,i)=>sum+i.quantity,0)>warranty.quantity)) {
      toast.error('La reposición debe usar el producto y hasta la cantidad registrada en la garantía.');return;
    }
    if (pricedItems.some(i => !Number.isFinite(i.discount_percent) || i.discount_percent<0 || i.discount_percent>100 || (i.discount_percent>0 && !i.discount_reason.trim()))) {
      toast.error('Captura un descuento entre 0 y 100% y su motivo para cada producto.');
      return;
    }
    if (!selectedCustomerId) {
      toast.error('Por favor selecciona un cliente (o asegúrate de estar registrado como cliente).');
      return;
    }
    
    if (!selectedBranchId) {
      toast.error('Por favor selecciona una sucursal para el envío.');
      return;
    }

    if (isStaff && (!warehouseId || !priceListId || loadingPrices || priceError || missingPrices)) {
      toast.error('Selecciona almacén y lista con precio para todos los productos.');
      return;
    }
    const selectedBranch = branches.find(b => b.id === selectedBranchId);
    const branchAddress = selectedBranch 
      ? `${selectedBranch.name} - ${selectedBranch.street || ''} ${selectedBranch.exterior_number || ''}, ${selectedBranch.municipality || ''}`
      : '';

    setIsLoading(true);
    try {
      await ordersService.createOrder({
        customer_id: selectedCustomerId,
        requires_invoice: requiresInvoice,
        warranty_return_id: isAdmin ? warrantyId || undefined : undefined,
        warehouse_id: warehouseId || undefined,
        price_list_id: priceListId || undefined,
        branch_id: selectedBranchId,
        payment_type: paymentType,
        credit_term_days: paymentType === 'CREDITO' ? creditTerm : undefined,
        total_amount: orderTotal,
        shipping_address: branchAddress,
        items: pricedItems.map(i => ({
          product_id: i.product_id,
          quantity: i.quantity,
          unit_price: i.price!,
          subtotal: i.price! * i.quantity,
          discount_percent: i.discount_percent, discount_reason: i.discount_reason
        }))
      });
      
      clearCart();
      sessionStorage.removeItem('warranty-return-id');
      setIsSuccess(true);
    } catch (error) {
      console.error('Error creating order', error);
      toast.error((error as {message?: string})?.message || 'Ocurrió un error al crear el pedido.');
    } finally {
      setIsLoading(false);
    }
  };

  if (isSuccess) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] text-center space-y-6">
        <div className="w-20 h-20 bg-green-100 rounded-full flex items-center justify-center mb-4">
          <CheckCircle2 className="w-10 h-10 text-green-600" />
        </div>
        <h2 className="text-[28px] font-bold tracking-tight text-ink">¡Pedido Confirmado!</h2>
        <p className="text-[15px] text-muted max-w-md">
          Tu pedido ha sido registrado exitosamente y está siendo validado por nuestro equipo.
        </p>
        <div className="flex gap-4 pt-4">
          <button 
            onClick={() => navigate('/catalog/products')}
            className="px-6 py-2.5 bg-gray-100 hover:bg-gray-200 text-ink rounded-xl font-medium transition-colors"
          >
            Seguir Comprando
          </button>
          <button 
            onClick={() => navigate(isAdmin || profile?.user_type === 'AGENT' ? '/orders' : '/my-orders')}
            className="px-6 py-2.5 bg-accent hover:bg-accent-hover text-white rounded-xl font-medium transition-colors"
          >
            Ver mis Pedidos
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-8">
      <div className="flex items-center gap-4">
        <button 
          onClick={() => navigate(-1)}
          className="p-2 hover:bg-gray-100 rounded-xl transition-colors text-gray-500"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div>
          <h2 className="text-[28px] font-bold tracking-tight text-ink">Checkout</h2>
          <p className="text-[15px] text-muted mt-1">Revisa y confirma tu pedido</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-white border border-gray-200/60 rounded-2xl p-6 shadow-sm">
            <h3 className="text-lg font-semibold text-ink mb-6">Detalles del Pedido</h3>
            
            <div className="space-y-4">
              {isStaff && <div className="space-y-4">
                {loadingPrices && <p className="text-sm">Consultando precios de lista...</p>}
                {(priceError || (priceListId && !loadingPrices && missingPrices)) && <p className="text-sm text-red-600">Hay productos sin precio en la lista asignada o no se pudo consultar.</p>}
              </div>}
              {(isAdmin || profile?.user_type === 'AGENT') && (
                <div className="z-10 relative">
                  <AsyncSearchSelect
                    label="Seleccionar Cliente"
                    value={selectedCustomerId}
                    onChange={setSelectedCustomerId}
                    onSearch={handleSearchCustomers}
                    options={customerOptions}
                    isLoading={isSearchingCustomers}
                    placeholder="Buscar cliente..."
                    emptyMessage="No se encontraron clientes"
                    onClear={() => setSelectedCustomerId('')}
                  />
                </div>
              )}

              <div>
                <label className="block text-[13px] font-medium text-gray-700 mb-1">
                  Sucursal de Envío
                </label>
                <select
                  value={selectedBranchId}
                  onChange={(e) => setSelectedBranchId(e.target.value)}
                  disabled={!selectedCustomerId || branches.length === 0}
                  className="w-full px-4 py-2.5 bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-4 focus:ring-accent/15 focus:border-accent transition disabled:opacity-50"
                >
                  <option value="">
                    {!selectedCustomerId 
                      ? 'Primero selecciona un cliente' 
                      : branches.length === 0 
                        ? 'El cliente no tiene sucursales' 
                        : 'Selecciona una sucursal...'
                    }
                  </option>
                  {branches.map(b => (
                    <option key={b.id} value={b.id}>
                      {b.name} {b.street ? `- ${b.street}` : ''}
                    </option>
                  ))}
                </select>
              </div>

              <CreditSelector
                paymentType={paymentType}
                onPaymentTypeChange={setPaymentType}
                creditTerm={creditTerm}
                onCreditTermChange={setCreditTerm}
                isStaff={isAdmin || profile?.user_type === 'AGENT'}
              />
              <div className="pt-4 border-t border-gray-100 space-y-3">
                <label className="flex items-center gap-3 text-[14px] font-medium text-ink cursor-pointer">
                  <input type="checkbox" checked={requiresInvoice} disabled={!selectedCustomerId} onChange={e => setRequiresInvoice(e.target.checked)} className="w-4 h-4 rounded border-gray-300 accent-accent" />
                  Requiere factura
                </label>
              </div>
            </div>
          </div>

          <div className="bg-white border border-gray-200/60 rounded-2xl p-6 shadow-sm">
            <h3 className="text-lg font-semibold text-ink mb-4">Productos</h3>
            {isAdmin && <label className="block text-[13px] mb-5">Reposición por garantía (opcional)<select value={warrantyId} disabled={warranties.isLoading || !!warranties.error} onChange={e=>{setWarrantyId(e.target.value);sessionStorage.removeItem('warranty-return-id');}} className="block w-full border border-gray-200 rounded-lg p-2 mt-1"><option value="">Venta normal</option>{filteredWarranties.map((r: any)=><option value={r.id} key={r.id}>{r.item.products?.code} · {r.quantity} pieza(s) · {r.id.slice(0,8)}</option>)}</select>{warranties.error && <span className="text-red-600">No se pudieron consultar las garantías.</span>}{warrantyId && <p className="text-muted mt-2">La reposición consume inventario. Su importe marcado pagado no se cuenta como una nueva venta en el reporte de ganancias.</p>}</label>}
            <div className="space-y-4">
              {pricedItems.map(item => (
                <div key={item.product_id} className="flex justify-between items-center py-2 border-b border-gray-50 last:border-0">
                  <div className="flex gap-4 items-center">
                    <span className="w-8 h-8 flex items-center justify-center bg-gray-100 rounded-lg text-sm font-medium text-gray-600">
                      {item.quantity}
                    </span>
                    <div>
                      <p className="text-[14px] font-medium text-ink">{item.name}</p>
                      <p className="text-[12px] text-muted">{item.code}</p>
                      {isStaff && <div className="flex flex-wrap gap-3 mt-3 text-[12px]">
                        <p className="w-full text-muted">Precio de lista: {item.listPrice == null ? 'Sin precio' : new Intl.NumberFormat('es-MX', {style:'currency',currency:'MXN'}).format(item.listPrice)}</p>
                        <label>Descuento (%)<input aria-label={`Descuento ${item.code}`} type="number" min="0" max="100" step="any" value={discounts[item.product_id]?.percent || ''} onChange={e=>setDiscounts(old=>({...old,[item.product_id]:{reason:old[item.product_id]?.reason || '',percent:e.target.value}}))} className="block w-24 mt-1 px-3 py-2 border border-gray-200 rounded-lg" /></label>
                        <label>Precio final por unidad ($)<input aria-label={`Precio final ${item.code}`} disabled={item.listPrice==null || item.listPrice===0} type="number" min="0" max={item.listPrice ?? 0} step="0.01" value={item.price ?? ''} onChange={e=>{if(item.listPrice && e.target.value!=='')setDiscounts(old=>({...old,[item.product_id]:{reason:old[item.product_id]?.reason || '',percent:String(100*(1-Number(e.target.value)/item.listPrice!))}}));}} className="block w-36 mt-1 px-3 py-2 border border-gray-200 rounded-lg" /></label>
                        <label>Motivo<input value={discounts[item.product_id]?.reason || ''} onChange={e=>setDiscounts(old=>({...old,[item.product_id]:{percent:old[item.product_id]?.percent || '',reason:e.target.value}}))} className="block mt-1 px-3 py-2 border border-gray-200 rounded-lg" /></label>
                        <p className="w-full text-ink">Precio final por unidad: {item.price == null ? 'Sin precio' : new Intl.NumberFormat('es-MX', {style:'currency',currency:'MXN'}).format(item.price)}</p>
                      </div>}
                    </div>
                  </div>
                  <span className="font-medium text-ink">
                    {new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format((item.price ?? 0) * item.quantity)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="lg:col-span-1">
          <div className="bg-white border border-gray-200/60 rounded-2xl p-6 shadow-sm sticky top-6">
            <h3 className="text-lg font-semibold text-ink mb-6">Resumen</h3>
            
            <div className="space-y-3 pb-6 border-b border-gray-100">
              <div className="flex justify-between items-center text-[14px] text-gray-600">
                <span>Subtotal ({items.length} prod.)</span>
                <span>{new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(orderTotal)}</span>
              </div>
            </div>

            <div className="flex justify-between items-center py-4 text-lg font-bold text-ink">
              <span>Total</span>
              <span>{new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(orderTotal)}</span>
            </div>

            <button
              onClick={handleConfirmOrder}
              disabled={isLoading || !selectedCustomerId || (isStaff && (!warehouseId || !priceListId || loadingPrices || !!priceError || missingPrices))}
              className="w-full bg-accent hover:bg-accent-hover disabled:bg-gray-300 disabled:cursor-not-allowed text-white py-3.5 rounded-xl font-medium transition-colors flex items-center justify-center gap-2"
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  Procesando...
                </>
              ) : (
                <>
                  Confirmar Pedido
                  <ChevronRight className="w-4 h-4" />
                </>
              )}
            </button>
            {(!selectedCustomerId && !isAdmin && profile?.user_type !== 'AGENT') && (
               <p className="text-xs text-center text-red-500 mt-2">No se encontró tu perfil de cliente. Contacta a soporte.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
