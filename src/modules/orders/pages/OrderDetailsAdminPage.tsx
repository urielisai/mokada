import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ordersService, type DeliveryReturnItemInput, type DeliveryReturnRecord, type OrderStockStatus } from '../services/orders.service';
import { statusConfig } from './OrdersPage';
import { ArrowLeft, ArrowRightLeft, Save, Loader2, Calendar, Plus, Minus, Trash2, ShieldCheck, FileText, Printer, PackageX } from 'lucide-react';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';
import toast from 'react-hot-toast';
import { generateReceiptPdf, generateConsolidatedReceiptPdf } from '../utils/generateReceiptPdf';
import { generateWarehouseOrderPdf } from '../utils/generateWarehouseOrderPdf';
import { calculateItemTaxBreakdown, calculateOrderItemsTaxSummary } from '../utils/orderTax';
import { supabase } from '../../../lib/supabase/client';
import { useWarehouses } from '../../inventory/hooks/useInventory';
import { Modal } from '../../../components/ui/Modal';
import { ImageUpload } from '../../../components/ui/ImageUpload';
import { AddProductToOrderModal } from '../components/AddProductToOrderModal';
import { OrderItemDiscount } from '../components/OrderItemDiscount';
import { OrderReturns } from '../components/OrderReturns';
import { OrderInvoiceRequests } from '../components/OrderInvoiceRequests';
import { DeliverySignatureModal } from '../components/DeliverySignatureModal';
import { DeliveryReturnModal } from '../components/DeliveryReturnModal';

export const OrderDetailsAdminPage = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const [order, setOrder] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isSignatureModalOpen, setIsSignatureModalOpen] = useState(false);
  const [isDeliveryReturnModalOpen, setIsDeliveryReturnModalOpen] = useState(false);
  const [deliveryReceipt, setDeliveryReceipt] = useState<Awaited<ReturnType<typeof ordersService.getDeliveryReceipt>>>(null);
  const [deliveryReturns, setDeliveryReturns] = useState<DeliveryReturnRecord[]>([]);
  const [currentUserProfile, setCurrentUserProfile] = useState<any>(null);
  const [stockStatus, setStockStatus] = useState<Map<string, OrderStockStatus>>(new Map());

  // Form states
  const { data: warehouses } = useWarehouses();
  const [warehouseId, setWarehouseId] = useState('');
  const [status, setStatus] = useState('');
  const [estimatedDate, setEstimatedDate] = useState('');
  const [adminComments, setAdminComments] = useState('');

  // Payment states
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'TRANSFER'>('CASH');
  const [paymentAmount, setPaymentAmount] = useState('');
  const [evidenceFile, setEvidenceFile] = useState<File | null>(null);
  const [isProcessingPayment, setIsProcessingPayment] = useState(false);
  
  // Reject states
  const [isRejectModalOpen, setIsRejectModalOpen] = useState(false);
  const [paymentToReject, setPaymentToReject] = useState<string | null>(null);
  const [rejectComments, setRejectComments] = useState('');
  
  // Items modifiers
  const [isAddProductModalOpen, setIsAddProductModalOpen] = useState(false);
  const [isUpdatingItem, setIsUpdatingItem] = useState<string | null>(null);

  useEffect(() => {
    fetchCurrentUser();
    if (id) {
      fetchOrder(id, true);

      const channel = supabase.channel(`order_${id}_changes`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'sales_orders', filter: `id=eq.${id}` },
          () => fetchOrder(id, false)
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'sales_order_payments', filter: `order_id=eq.${id}` },
          () => fetchOrder(id, false)
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'sales_order_delivery_returns', filter: `order_id=eq.${id}` },
          () => fetchOrder(id, false)
        )
        .subscribe();

      return () => {
        supabase.removeChannel(channel);
      };
    }
  }, [id]);

  const fetchCurrentUser = async () => {
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      const { data } = await supabase.from('user_profiles').select('*').eq('auth_user_id', user.id).single();
      setCurrentUserProfile(data);
    }
  };

  const fetchOrder = async (orderId: string, showLoader = false) => {
    try {
      if (showLoader) setIsLoading(true);
      const data = await ordersService.getOrderById(orderId);
      setOrder(data);
      // Stock labels are a hint; the order still loads if they fail.
      ordersService.getOrderStockStatus(orderId)
        .then(rows => setStockStatus(new Map(rows.map(row => [row.product_id, row]))))
        .catch(error => console.error('Error fetching order stock:', error));
      const [receipt, returnedAtDelivery] = await Promise.all([
        ordersService.getDeliveryReceipt(orderId),
        ordersService.getDeliveryReturns(orderId).catch(() => [] as DeliveryReturnRecord[]),
      ]);
      setDeliveryReceipt(receipt);
      setDeliveryReturns(returnedAtDelivery);
      setStatus(data.status);
      setWarehouseId((data as {warehouse_id?: string}).warehouse_id || '');
      setEstimatedDate(data.estimated_delivery_date || '');
      setAdminComments(data.admin_comments || '');
    } catch (error) {
      console.error('Error fetching order:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSave = async () => {
    if (!id) return;
    try {
      setIsSaving(true);
      const updates = {
        warehouse_id: warehouseId || null,
        status,
        estimated_delivery_date: estimatedDate || null,
        admin_comments: adminComments
      };
      
      const updatedOrder = await ordersService.updateOrder(id, updates);
      setOrder({ ...order, ...updatedOrder });
      toast.success('Pedido actualizado');
    } catch (error) {
      console.error('Error updating order:', error);
      toast.error((error as {message?: string})?.message || 'Error al actualizar el pedido');
    } finally {
      setIsSaving(false);
    }
  };

  const handleMarkDelivered = async (
    signedByName: string,
    signature: Blob,
    returnedItems: DeliveryReturnItemInput[],
    returnReason: string,
  ) => {
    if (!id) return;
    try {
      setIsSaving(true);
      await ordersService.markOrderAsDelivered(id, signedByName, signature, returnedItems, returnReason);
      await fetchOrder(id);
      setIsSignatureModalOpen(false);
      toast.success(
        returnedItems.length > 0
          ? 'Entrega confirmada, devolución aplicada y total actualizado'
          : 'Entrega confirmada con firma de recibido',
      );
    } catch (error) {
      console.error(error);
      toast.error((error as {message?: string})?.message || 'Error al marcar como entregado');
    } finally {
      setIsSaving(false);
    }
  };

  const handleRegisterDeliveryReturns = async (
    returnedItems: DeliveryReturnItemInput[],
    reason: string,
  ) => {
    if (!id) return;
    try {
      setIsSaving(true);
      await ordersService.registerDeliveryReturns(id, returnedItems, reason);
      await fetchOrder(id);
      setIsDeliveryReturnModalOpen(false);
      toast.success('Devolución en entrega registrada, inventario reintegrado y total actualizado');
    } catch (error) {
      console.error(error);
      toast.error((error as { message?: string })?.message || 'No se pudo registrar la devolución en entrega');
    } finally {
      setIsSaving(false);
    }
  };

  const handleApprovePayment = async (paymentId: string) => {
    try {
      await ordersService.approvePayment(paymentId);
      toast.success('Pago aprobado');
      fetchOrder(id!);
    } catch (error) {
      console.error(error);
      toast.error('Error al aprobar el pago');
    }
  };

  const handleRejectPaymentClick = (paymentId: string) => {
    setPaymentToReject(paymentId);
    setRejectComments('');
    setIsRejectModalOpen(true);
  };

  const handleConfirmRejectPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paymentToReject) return;
    
    try {
      setIsProcessingPayment(true);
      await ordersService.rejectPayment(paymentToReject, rejectComments);
      toast.success('Pago rechazado');
      setIsRejectModalOpen(false);
      setPaymentToReject(null);
      setRejectComments('');
      fetchOrder(id!);
    } catch (error) {
      console.error(error);
      toast.error('Error al rechazar el pago');
    } finally {
      setIsProcessingPayment(false);
    }
  };

  const handleApproveCredit = async () => {
    if (!id) return;
    try {
      setIsSaving(true);
      await ordersService.approveCreditRequest(id);
      toast.success('Solicitud de crédito autorizada.');
      fetchOrder(id);
    } catch (err) {
      console.error(err);
      toast.error('Error al autorizar el crédito.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleRejectCredit = async () => {
    if (!id) return;
    try {
      setIsSaving(true);
      await ordersService.rejectCreditRequest(id);
      toast.success('Solicitud de crédito rechazada.');
      fetchOrder(id);
    } catch (err) {
      console.error(err);
      toast.error('Error al rechazar la solicitud de crédito.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleUpdateItemQuantity = async (itemId: string, currentQuantity: number, change: number) => {
    const newQuantity = currentQuantity + change;
    if (newQuantity < 1) return;
    
    try {
      setIsUpdatingItem(itemId);
      await ordersService.updateOrderItemQuantity(itemId, newQuantity);
      fetchOrder(id!);
    } catch (error) {
      console.error(error);
      toast.error('Error al actualizar la cantidad');
    } finally {
      setIsUpdatingItem(null);
    }
  };

  const handleRemoveItem = async (itemId: string) => {
    if (!window.confirm('¿Estás seguro de que deseas eliminar este producto?')) return;
    try {
      setIsUpdatingItem(itemId);
      await ordersService.removeOrderItem(itemId);
      fetchOrder(id!);
      toast.success('Producto eliminado');
    } catch (error) {
      console.error(error);
      toast.error('Error al eliminar el producto');
    } finally {
      setIsUpdatingItem(null);
    }
  };

  const handleRegisterPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!id) return;
    
    const amount = parseFloat(paymentAmount);
    if (isNaN(amount) || amount <= 0) {
      toast.error('Monto inválido');
      return;
    }

    if (paymentMethod === 'TRANSFER' && !evidenceFile) {
      toast.error('Debes adjuntar el comprobante de transferencia');
      return;
    }

    try {
      setIsProcessingPayment(true);
      await ordersService.registerPayment(id, amount, paymentMethod, evidenceFile || undefined);
      
      if (paymentMethod === 'CASH') {
        toast.success('Pago en efectivo registrado (Aprobado automáticamente)');
      } else {
        toast.success('Pago por transferencia registrado. En espera de aprobación.');
      }
      
      setIsPaymentModalOpen(false);
      setPaymentAmount('');
      setEvidenceFile(null);
      setPaymentMethod('CASH');
      fetchOrder(id);
    } catch (error) {
      console.error(error);
      toast.error('Error al registrar el pago');
    } finally {
      setIsProcessingPayment(false);
    }
  };

  const getPaymentMethodLabel = (payment: any) => {
    if (payment.is_manual_settlement) return 'Registro manual';
    if (payment.payment_method === 'CASH') return 'Efectivo';
    if (payment.payment_method === 'TRANSFER') return 'Transferencia';
    return 'Tarjeta';
  };

  const getOrderRouteInfo = (orderData: any) => {
    const directBranch = Array.isArray(orderData?.customer_branches)
      ? orderData.customer_branches[0]
      : orderData?.customer_branches;
    const customerBranches = Array.isArray(orderData?.customers?.customer_branches)
      ? orderData.customers.customer_branches
      : [];
    const fallbackBranch =
      customerBranches.find((b: any) => b.is_main && b.routes) ||
      customerBranches.find((b: any) => b.routes) ||
      customerBranches[0];
    const branch = directBranch || fallbackBranch;
    const routeObj = Array.isArray(branch?.routes) ? branch.routes[0] : branch?.routes;
    const routeLabel = routeObj
      ? [routeObj.code, routeObj.name].filter(Boolean).join(' - ')
      : undefined;
    const agentObj = Array.isArray(routeObj?.agent) ? routeObj.agent[0] : routeObj?.agent;
    const routeAgentName = agentObj
      ? `${agentObj.first_name || ''} ${agentObj.last_name || ''}`.trim() || undefined
      : undefined;

    return {
      branch,
      branchName: branch?.name || undefined,
      routeLabel,
      routeAgentName,
    };
  };

  const getItemSaleKey = (item: any): string => {
    const product = item?.products;
    if (!product) return 'S/C';
    if (product.item_type === 'PURCHASE' && Array.isArray(product.sale_links) && product.sale_links.length > 0) {
      const defaultLink = product.sale_links.find((l: any) => l.is_default) || product.sale_links[0];
      const saleObj = Array.isArray(defaultLink?.sale) ? defaultLink.sale[0] : defaultLink?.sale;
      if (saleObj?.code) return saleObj.code;
    }
    return product.code || 'S/C';
  };

  const handleDownloadReceipt = (payment: any) => {
    const sortedApproved = [...(order.sales_order_payments || [])]
      .filter((p: any) => p.status === 'APPROVED')
      .sort((a: any, b: any) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

    let previouslyPaid = 0;
    for (const p of sortedApproved) {
      if (p.id === payment.id) break;
      previouslyPaid += Number(p.amount) || 0;
    }

    const currentAmount = Number(payment.amount) || 0;
    const { branchName, routeLabel, routeAgentName } = getOrderRouteInfo(order);

    void generateReceiptPdf({
      orderId: order.id,
      customerName: order.customers?.name || 'Cliente',
      branchName,
      routeName: routeLabel,
      agentName: routeAgentName || currentUserProfile?.name || 'Agente Mokada',
      paymentMethod: getPaymentMethodLabel(payment),
      amountPaidNow: currentAmount,
      totalOrderAmount: order.total_amount,
      totalPreviouslyPaid: previouslyPaid,
      remainingBalance: Math.max(order.total_amount - (previouslyPaid + currentAmount), 0),
      date: format(new Date(payment.created_at), "dd/MM/yyyy HH:mm"),
      items: order.sales_order_items.map((item: any) => ({
        code: getItemSaleKey(item),
        name: item.products?.name,
        quantity: item.quantity,
        unitPrice: item.unit_price,
        subtotal: item.subtotal
      }))
    });
  };

  const handleDownloadAllPaymentsReceipt = () => {
    const sortedPayments = [...(order.sales_order_payments || [])].sort(
      (a: any, b: any) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    );

    const totalPaid = Number(order.amount_paid) || 0;
    const { branchName, routeLabel, routeAgentName } = getOrderRouteInfo(order);

    void generateConsolidatedReceiptPdf({
      orderId: order.id,
      customerName: order.customers?.name || 'Cliente',
      branchName,
      routeName: routeLabel,
      agentName: routeAgentName || currentUserProfile?.name || 'Agente Mokada',
      date: format(new Date(), "dd/MM/yyyy HH:mm"),
      totalOrderAmount: order.total_amount,
      totalPaid,
      remainingBalance: Math.max(order.total_amount - totalPaid, 0),
      items: (order.sales_order_items || []).map((item: any) => ({
        code: getItemSaleKey(item),
        name: item.products?.name,
        quantity: item.quantity,
        unitPrice: item.unit_price,
        subtotal: item.subtotal
      })),
      payments: sortedPayments.map((payment: any) => ({
        date: format(new Date(payment.created_at), "dd/MM/yyyy HH:mm"),
        method: getPaymentMethodLabel(payment),
        status: payment.status === 'APPROVED' ? 'Aprobado' : payment.status === 'REJECTED' ? 'Rechazado' : 'Pendiente',
        amount: Number(payment.amount) || 0
      }))
    });
  };

  const handlePrintWarehouseOrder = () => {
    if (!order) return;
    const selectedWarehouse = warehouses?.find(w => w.id === (warehouseId || order.warehouse_id));
    const currentStatusKey = (status || order.status) as keyof typeof statusConfig;
    const statusLabel = statusConfig[currentStatusKey]?.label || order.status;
    const { branch, branchName, routeLabel, routeAgentName } = getOrderRouteInfo(order);
    const effectiveEstimatedDate = estimatedDate || order.estimated_delivery_date;
    const paymentTypeLabel =
      order.payment_type === 'CREDITO'
        ? `Crédito (${order.credit_term_days || 15} días)`
        : 'Contado';

    void generateWarehouseOrderPdf({
      orderId: order.id,
      orderDate: format(new Date(order.created_at), "dd/MM/yyyy HH:mm", { locale: es }),
      printedAt: format(new Date(), "dd/MM/yyyy HH:mm", { locale: es }),
      statusLabel,
      paymentTypeLabel,
      warehouseName: selectedWarehouse?.name || 'Por asignar',
      routeName: routeLabel,
      routeAgentName,
      estimatedDeliveryDate: effectiveEstimatedDate
        ? format(new Date(`${effectiveEstimatedDate}T00:00:00`), "d 'de' MMMM, yyyy", { locale: es })
        : undefined,
      customerName: order.customers?.name || 'Cliente',
      customerPhone: order.customers?.phone || branch?.phone_primary || undefined,
      branchName,
      shippingAddress: order.shipping_address || undefined,
      comments: adminComments || order.admin_comments || undefined,
      isWarrantyReplacement: !!order.warranty_return_id,
      totalAmount: Number(order.total_amount) || 0,
      items: (order.sales_order_items || []).map((item: any) => ({
        code: getItemSaleKey(item),
        name: item.products?.name || 'Producto',
        quantity: Number(item.quantity) || 0,
        unitPrice: Number(item.unit_price) || 0,
        subtotal: Number(item.subtotal) || 0,
      })),
    });
  };

  if (isLoading || !order) {
    return (
      <div className="flex justify-center items-center h-64">
        <Loader2 className="w-8 h-8 animate-spin text-accent" />
      </div>
    );
  }

  const isShippedOrDelivered = order.status === 'SHIPPED' || order.status === 'DELIVERED' || order.status === 'CANCELLED';
  const isAdminUser = currentUserProfile?.user_type === 'ADMIN';
  const showStock = !isShippedOrDelivered && !order.inventory_posted_at;
  const formatCurrency = (amount: number) =>
    new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(amount || 0));
  const orderTaxSummary = calculateOrderItemsTaxSummary(
    (order.sales_order_items || []).map((item: any) => ({
      quantity: Number(item.quantity) || 0,
      unitPrice: Number(item.unit_price) || 0,
      subtotal: Number(item.subtotal) || 0,
    })),
    Number(order.total_amount) || 0
  );
  const keyCodes = new Map<string, string>((order.sales_order_items || []).map((item: any) => [item.product_id, item.products?.code]));
  const transfersNeeded = showStock
    ? [...stockStatus.values()].filter(row => row.status === 'TRANSFER' && row.purchase_product_id)
    : [];
  const createTransfer = () => navigate('/inventory/transfers/new', { state: { prefill: {
    destination_warehouse_id: order.warehouse_id || null,
    notes: `Pedido #${order.id.slice(0, 8)}`,
    items: transfersNeeded.map(row => ({
      product_id: row.purchase_product_id,
      destination_product_id: row.product_id,
      quantity: Math.min(Number(row.missing), Number(row.purchase_available ?? 0))
    }))
  } } });

  return (
    <div className="space-y-6 max-w-5xl min-w-0 mx-auto">
      <div className="flex items-start gap-2 sm:gap-4">
        <button 
          onClick={() => navigate('/orders')}
          className="shrink-0 p-2 hover:bg-gray-100 rounded-xl transition-colors text-gray-500"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div className="min-w-0 flex-1 flex flex-col gap-4 lg:flex-row lg:justify-between lg:items-start">
          <div className="min-w-0">
            <h2 className="text-[23px] sm:text-[28px] font-bold tracking-tight text-ink break-words">
              Pedido #{order.id.split('-')[0].toUpperCase()}
            </h2>
            <p className="text-[13px] sm:text-[15px] text-muted mt-1">
              Realizado el {format(new Date(order.created_at), "d 'de' MMMM, yyyy HH:mm", { locale: es })}
            </p>
          </div>
          
          <div className="flex w-full lg:w-auto flex-col sm:flex-row sm:flex-wrap gap-2 sm:gap-3">
            <button
              type="button"
              onClick={handlePrintWarehouseOrder}
              className="w-full sm:w-auto justify-center px-4 py-2.5 text-[14px] font-medium text-ink bg-white border border-gray-200 rounded-xl hover:bg-gray-50 transition-colors shadow-sm flex items-center gap-2"
            >
              <Printer className="w-4 h-4 text-accent" />
              Imprimir pedido (Almacén)
            </button>
            {order.inventory_posted_at && order.status !== 'CANCELLED' && (
              <button className="w-full sm:w-auto px-4 py-2.5 text-[14px] font-medium text-red-600 bg-white border border-gray-200 rounded-xl hover:bg-red-50 hover:border-red-200 transition-colors shadow-sm disabled:opacity-50" disabled={isSaving}
                onClick={async () => {
                  if (!window.confirm('¿Cancelar el pedido y reintegrar los productos al almacén? Los pagos registrados se conservan para conciliarlos.')) return;
                  setIsSaving(true);
                  try {
                    await ordersService.updateOrder(order.id, { status: 'CANCELLED' });
                    await fetchOrder(order.id);
                    toast.success('Pedido cancelado e inventario reintegrado');
                  } catch (error) { toast.error((error as {message?: string})?.message || 'No se pudo cancelar'); }
                  finally { setIsSaving(false); }
                }}>Cancelar y reintegrar</button>
            )}
            {(order.status === 'SHIPPED' || order.status === 'DELIVERED') &&
              !order.warranty_return_id &&
              order.sales_order_items?.length > 0 && (
                <button
                  type="button"
                  onClick={() => setIsDeliveryReturnModalOpen(true)}
                  disabled={isSaving}
                  className="w-full sm:w-auto justify-center px-4 py-2.5 text-[14px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-xl hover:bg-amber-100 transition-colors shadow-sm disabled:opacity-50 flex items-center gap-2"
                >
                  <PackageX className="w-4 h-4" />
                  Devolución en entrega
                </button>
              )}
            {order.status === 'SHIPPED' && (
              <button
                onClick={() => setIsSignatureModalOpen(true)}
                disabled={isSaving}
                className="w-full sm:w-auto bg-green-600 hover:bg-green-700 text-white px-4 py-2.5 rounded-xl text-[14px] font-medium transition-colors disabled:opacity-50"
              >
                Firmar y confirmar entrega
              </button>
            )}
            
            {!isShippedOrDelivered && <button
              onClick={handleSave}
              disabled={isSaving || isShippedOrDelivered}
              className="w-full sm:w-auto justify-center bg-accent hover:bg-accent-hover text-white px-6 py-2.5 rounded-xl text-[14px] font-medium transition-colors disabled:bg-gray-300 disabled:cursor-not-allowed flex items-center gap-2 shadow-sm"
            >
              {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              Guardar Cambios
            </button>}
          </div>
        </div>
      </div>

      {order.payment_type === 'CREDITO' && (
        <div className={`p-4 rounded-2xl border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 ${
          order.credit_approval_status === 'PENDING'
            ? 'bg-purple-50 border-purple-200 text-purple-900'
            : order.credit_approval_status === 'APPROVED'
            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
            : 'bg-red-50 border-red-200 text-red-900'
        }`}>
          <div className="flex items-start gap-3">
            <ShieldCheck className="w-5 h-5 mt-0.5 shrink-0" />
            <div>
              <p className="font-semibold text-sm">
                Modalidad de Pago: Crédito a {order.credit_term_days || 15} días
              </p>
              <p className="text-xs opacity-90 mt-0.5">
                Estado de crédito: {
                  order.credit_approval_status === 'APPROVED'
                    ? order.due_date
                      ? `Autorizado · Fecha Límite de Pago: ${order.due_date}${
                          deliveryReceipt?.received_at
                            ? ` (entregado el ${format(new Date(deliveryReceipt.received_at), 'dd/MM/yyyy')})`
                            : ''
                        }`
                      : `Autorizado (el plazo de ${order.credit_term_days || 15} días inicia al entregarse el pedido)`
                    : order.credit_approval_status === 'PENDING'
                    ? 'Pendiente de autorización por Administrador'
                    : 'Rechazado'
                }
              </p>
            </div>
          </div>

          {order.credit_approval_status === 'PENDING' && currentUserProfile?.user_type === 'ADMIN' && (
            <div className="flex gap-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={handleApproveCredit}
                disabled={isSaving}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold transition-colors disabled:opacity-50 shadow-sm"
              >
                Autorizar Crédito
              </button>
              <button
                type="button"
                onClick={handleRejectCredit}
                disabled={isSaving}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-semibold transition-colors disabled:opacity-50 shadow-sm"
              >
                Rechazar
              </button>
            </div>
          )}
        </div>
      )}

      {isShippedOrDelivered && (
        <div className="bg-yellow-50 border border-yellow-200 text-yellow-800 px-4 py-3 rounded-xl text-sm">
          Este pedido ya está en estado {statusConfig[order.status as keyof typeof statusConfig]?.label}. Ya no se pueden realizar modificaciones.
        </div>
      )}

      <div className="space-y-6">
        <div className="bg-white border border-gray-200/60 rounded-2xl p-4 sm:p-6 shadow-sm">
          <h3 className="font-semibold text-ink mb-5">Gestión del Pedido</h3>
          
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            <div className="flex flex-col">
              <label className="block text-[13px] font-medium text-ink mb-1.5">Almacén de salida</label>
              <select value={warehouseId} disabled={!!order.inventory_posted_at || order.status === 'CANCELLED'} onChange={e => setWarehouseId(e.target.value)} className="w-full px-4 py-2 bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-4 focus:ring-accent/15 focus:border-accent transition disabled:opacity-50 text-[14px] text-ink">
                <option value="">Selecciona el almacén</option>
                {warehouses?.filter(w => (w.is_active && w.warehouse_role === 'SALES') || w.id === warehouseId).map(w => <option key={w.id} value={w.id} disabled={w.warehouse_role !== 'SALES'}>{w.name}{w.warehouse_role !== 'SALES' ? ' · no apto para venta' : ''}</option>)}
              </select>
              <p className="text-[11px] text-gray-500 mt-1.5 leading-tight">Los pedidos salen del almacén de ventas. Enviar descuenta existencias.</p>
            </div>
            
            <div className="flex flex-col">
              <label className="block text-[13px] font-medium text-gray-700 mb-1.5">
                Estado
              </label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                disabled={isShippedOrDelivered}
                className="w-full px-4 py-2 bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-4 focus:ring-accent/15 focus:border-accent disabled:opacity-70 transition text-sm"
              >
                {Object.entries(statusConfig).filter(([key]) => key !== 'DELIVERED' || status === 'DELIVERED').map(([key, value]) => (
                  <option key={key} value={key}>{value.label}</option>
                ))}
              </select>
            </div>

            <div className="flex flex-col">
              <label className="block text-[13px] font-medium text-gray-700 mb-1.5">
                Fecha Estimada de Entrega
              </label>
              <div className="relative">
                <Calendar className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                <input
                  type="date"
                  value={estimatedDate}
                  onChange={(e) => setEstimatedDate(e.target.value)}
                  disabled={isShippedOrDelivered}
                  className="w-full pl-9 pr-4 py-2 bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-4 focus:ring-accent/15 focus:border-accent disabled:opacity-70 transition text-sm"
                />
              </div>
            </div>

            <div className="md:col-span-2 lg:col-span-4 flex flex-col">
              <label className="block text-[13px] font-medium text-gray-700 mb-1.5">
                Aclaraciones / Comentarios
              </label>
              <textarea
                value={adminComments}
                onChange={(e) => setAdminComments(e.target.value)}
                disabled={isShippedOrDelivered}
                className="w-full px-4 py-2 bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-4 focus:ring-accent/15 focus:border-accent disabled:opacity-70 transition text-sm h-16 resize-none"
                placeholder="Notas para el cliente..."
              />
            </div>
          </div>
        </div>
          {order.warranty_return_id && <p className="p-4 bg-blue-50 border border-blue-100 rounded-xl text-sm">Reposición por garantía · {order.warranty_return_id.slice(0,8)}. Su pago manual no representa una segunda venta en el reporte de ganancias.</p>}
          {currentUserProfile?.user_type==='ADMIN' && order.status!=='CANCELLED' && <button disabled={isSaving} className="self-start px-4 py-2 bg-white border border-gray-200 rounded-lg text-sm text-accent disabled:opacity-50" onClick={async()=>{
            setIsSaving(true);try{await ordersService.markPaidManually(order.id);await fetchOrder(order.id);toast.success('Pedido marcado pagado manualmente');}catch(error){toast.error((error as Error).message);}finally{setIsSaving(false);}
          }}>Marcar pagado manualmente</button>}
          <OrderReturns order={order} />
          {deliveryReceipt && <div className="bg-white border border-gray-200/60 rounded-2xl p-6 shadow-sm">
            <h3 className="text-[16px] font-semibold text-ink">Firma de recibido</h3>
            <p className="text-[13px] text-muted mt-2">Recibió {deliveryReceipt.signed_by_name} · {new Date(deliveryReceipt.received_at).toLocaleString('es-MX')}</p>
            <button type="button" onClick={async () => { const tab = window.open('about:blank', '_blank'); if (tab) tab.opener = null; try { const url = await ordersService.getDeliverySignatureUrl(deliveryReceipt.signature_path); if (tab) tab.location.href = url; } catch (error) { tab?.close(); toast.error((error as Error).message); } }} className="mt-3 text-[13px] font-medium text-accent hover:underline">Ver firma</button>
          </div>}
          <DeliverySignatureModal
            isOpen={isSignatureModalOpen}
            onClose={() => setIsSignatureModalOpen(false)}
            onConfirm={handleMarkDelivered}
            saving={isSaving}
            items={order.sales_order_items || []}
            amountPaid={Number(order.amount_paid || 0)}
            allowDeliveryReturns={!order.warranty_return_id}
          />
          <DeliveryReturnModal
            isOpen={isDeliveryReturnModalOpen}
            onClose={() => setIsDeliveryReturnModalOpen(false)}
            onConfirm={handleRegisterDeliveryReturns}
            saving={isSaving}
            items={order.sales_order_items || []}
            amountPaid={Number(order.amount_paid || 0)}
          />
          {deliveryReturns.length > 0 && (
            <div className="bg-amber-50/70 border border-amber-200 rounded-2xl p-4 sm:p-6 shadow-sm space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <PackageX className="w-5 h-5 text-amber-700" />
                  <div>
                    <h3 className="text-[15px] font-semibold text-amber-950">Productos devueltos en entrega</h3>
                    <p className="text-[12px] text-amber-800">
                      Mercancía rechazada al entregar: ya fue descontada del total y reintegrada al inventario.
                    </p>
                  </div>
                </div>
                <span className="text-[14px] font-bold text-amber-900">
                  −{formatCurrency(deliveryReturns.reduce((sum, r) => sum + Number(r.returned_subtotal || 0), 0))}
                </span>
              </div>
              <div className="divide-y divide-amber-200/70 rounded-xl border border-amber-200/80 bg-white">
                {deliveryReturns.map((ret) => (
                  <div key={ret.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-3 text-[13px]">
                    <div className="min-w-0">
                      <p className="font-medium text-ink">
                        {ret.returned_quantity}x {ret.products?.name || 'Producto'}{' '}
                        {ret.products?.code && <span className="text-muted text-[12px]">({ret.products.code})</span>}
                      </p>
                      <p className="text-[12px] text-muted mt-0.5">
                        {format(new Date(ret.created_at), "d 'de' MMM, yyyy HH:mm", { locale: es })}
                        {ret.reason ? ` · Motivo: ${ret.reason}` : ''}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-semibold text-amber-800">−{formatCurrency(ret.returned_subtotal)}</p>
                      <p className="text-[11px] text-muted">{formatCurrency(ret.unit_price)} c/u</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
          {currentUserProfile?.user_type === 'ADMIN' && order.requires_invoice && (
            <OrderInvoiceRequests order={order} />
          )}
          {(() => {
            const { branchName, routeLabel, routeAgentName } = getOrderRouteInfo(order);
            return (
              <div className="bg-white border border-gray-200/60 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col sm:flex-row justify-between gap-4">
                <div>
                  <h3 className="text-[12px] font-semibold text-gray-500 uppercase tracking-wider mb-2">Cliente</h3>
                  <p className="font-medium text-ink">{order.customers?.name}</p>
                  {branchName && <p className="text-sm text-gray-600">Sucursal: {branchName}</p>}
                  <p className="text-sm text-gray-600">{order.customers?.email}</p>
                  {order.customers?.phone && <p className="text-sm text-gray-600">{order.customers?.phone}</p>}
                </div>
                <div>
                  <h3 className="text-[12px] font-semibold text-gray-500 uppercase tracking-wider mb-2">Ruta asignada</h3>
                  <p className="text-sm font-medium text-ink">{routeLabel || 'Sin ruta asignada'}</p>
                  {routeAgentName && <p className="text-xs text-gray-500 mt-0.5">Vendedor: {routeAgentName}</p>}
                </div>
                {order.shipping_address && (
                  <div>
                    <h3 className="text-[12px] font-semibold text-gray-500 uppercase tracking-wider mb-2">Dirección de envío</h3>
                    <p className="text-sm text-gray-600 max-w-xs">{order.shipping_address}</p>
                  </div>
                )}
              </div>
            );
          })()}

          <div className="bg-white border border-gray-200/60 rounded-2xl p-4 sm:p-6 shadow-sm">
            <div className="flex flex-wrap justify-between items-center gap-3 mb-4">
              <h3 className="font-semibold text-ink">Artículos del Pedido</h3>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handlePrintWarehouseOrder}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-ink bg-gray-100 hover:bg-gray-200/70 rounded-lg transition-colors"
                >
                  <Printer className="w-4 h-4 text-gray-600" />
                  Imprimir para almacén
                </button>
                {!isShippedOrDelivered && (
                  <button
                    onClick={() => setIsAddProductModalOpen(true)}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-accent bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors"
                  >
                    <Plus className="w-4 h-4" />
                    Añadir Producto
                  </button>
                )}
              </div>
            </div>
            
            {isAdminUser && transfersNeeded.length > 0 && (
              <div className="mb-4 p-4 rounded-xl bg-amber-50 border border-amber-200">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[14px] font-semibold text-amber-900">Para surtir este pedido hay que traspasar</p>
                    <ul className="mt-1 space-y-0.5 text-[13px] text-amber-900">
                      {transfersNeeded.map(row => (
                        <li key={row.product_id}>
                          {row.purchase_code} → {keyCodes.get(row.product_id)} · {Math.min(Number(row.missing), Number(row.purchase_available ?? 0))} pzas
                          {Number(row.purchase_available ?? 0) < Number(row.missing) && <span className="text-amber-700"> (solo hay {row.purchase_available} en el principal)</span>}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <button
                    type="button"
                    onClick={createTransfer}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-[13px] font-medium text-white bg-accent hover:bg-accent-hover rounded-lg transition-colors"
                  >
                    <ArrowRightLeft className="w-4 h-4" />
                    Crear traspaso
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-4 border-b border-gray-100 pb-4">
              {order.sales_order_items?.map((item: any) => (
                <div key={item.id} className="flex flex-col sm:flex-row sm:justify-between sm:items-start gap-3">
                  <div className="flex gap-4 items-start">
                    {!isShippedOrDelivered ? (
                       <div className="flex items-center bg-gray-50 border border-gray-200 rounded-lg overflow-hidden shrink-0 mt-0.5">
                         <button 
                           onClick={() => handleUpdateItemQuantity(item.id, item.quantity, -1)}
                           disabled={item.quantity <= 1 || isUpdatingItem === item.id}
                           className="p-1.5 text-gray-500 hover:bg-gray-100 disabled:opacity-50 transition-colors"
                         >
                           <Minus className="w-4 h-4" />
                         </button>
                         <span className="w-8 text-center text-sm font-medium text-ink">
                           {isUpdatingItem === item.id ? <Loader2 className="w-3 h-3 animate-spin mx-auto text-gray-400" /> : item.quantity}
                         </span>
                         <button 
                           onClick={() => handleUpdateItemQuantity(item.id, item.quantity, 1)}
                           disabled={isUpdatingItem === item.id}
                           className="p-1.5 text-gray-500 hover:bg-gray-100 disabled:opacity-50 transition-colors"
                         >
                           <Plus className="w-4 h-4" />
                         </button>
                       </div>
                    ) : (
                      <span className="w-8 h-8 flex items-center justify-center bg-gray-100 rounded-lg text-sm font-medium text-gray-600">
                        {item.quantity}
                      </span>
                    )}
                    
                    <div>
                      <p className="text-[14px] font-medium text-ink">{item.products?.name}</p>
                      <p className="text-[12px] text-muted">Clave: {getItemSaleKey(item)}</p>
                      {showStock && (() => {
                        const stock = stockStatus.get(item.product_id);
                        if (!stock || stock.status === 'OK') return null;
                        return (
                          <span className={`inline-block mt-1 px-2 py-0.5 rounded-full text-[11px] font-medium ${stock.status === 'TRANSFER' ? 'bg-amber-50 text-amber-800' : 'bg-red-50 text-red-700'}`}>
                            {stock.status === 'TRANSFER' ? 'Requiere traspaso' : 'Sin existencia'} · faltan {Number(stock.missing)}
                          </span>
                        );
                      })()}
                      {!isShippedOrDelivered && ['ADMIN','AGENT'].includes(currentUserProfile?.user_type) && <OrderItemDiscount item={item} onSaved={()=>fetchOrder(id!)} />}
                    </div>
                  </div>
                  
                  <div className="flex items-center justify-between sm:justify-end w-full sm:w-auto gap-4">
                    {(() => {
                      const itemTax = calculateItemTaxBreakdown(
                        Number(item.quantity) || 0,
                        Number(item.unit_price) || 0,
                        Number(item.subtotal) || 0
                      );
                      return (
                        <div className="text-right">
                          <p className="text-[14px] font-semibold text-ink">
                            {formatCurrency(itemTax.lineTotalWithIva)}
                          </p>
                          <p className="text-[11px] text-gray-500">
                            P. Unit: {formatCurrency(itemTax.unitPriceWithoutIva)} + IVA: {formatCurrency(itemTax.unitIva)} ({formatCurrency(itemTax.unitPriceWithIva)} c/u)
                          </p>
                          {itemTax.quantity > 1 && (
                            <p className="text-[11px] text-gray-400">
                              Subtotal: {formatCurrency(itemTax.lineSubtotalWithoutIva)} + IVA: {formatCurrency(itemTax.lineIva)}
                            </p>
                          )}
                        </div>
                      );
                    })()}
                    {!isShippedOrDelivered && (
                      <button
                        onClick={() => handleRemoveItem(item.id)}
                        disabled={isUpdatingItem === item.id}
                        className="p-2 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors disabled:opacity-50"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
            
            <div className="pt-4 space-y-2 max-w-xs ml-auto">
              <div className="flex justify-between text-sm text-gray-600">
                <span>Subtotal (sin IVA)</span>
                <span>{formatCurrency(orderTaxSummary.subtotal)}</span>
              </div>
              <div className="flex justify-between text-sm text-gray-600">
                <span>IVA (16%)</span>
                <span>{formatCurrency(orderTaxSummary.iva)}</span>
              </div>
              <div className="flex justify-between text-lg font-bold text-ink pt-2 border-t border-gray-100">
                <span>Monto Total</span>
                <span>{formatCurrency(orderTaxSummary.total)}</span>
              </div>
            </div>
          </div>
          
          {/* Pagos Section */}
          <div className="bg-white border border-gray-200/60 rounded-2xl p-6 shadow-sm mt-6">
            <div className="flex flex-wrap justify-between items-center gap-3 mb-6">
              <h3 className="font-semibold text-ink">Estado de Pagos</h3>
              <div className="flex flex-wrap items-center gap-2">
                {order.sales_order_payments?.length > 0 && (
                  <button
                    onClick={handleDownloadAllPaymentsReceipt}
                    className="px-4 py-2 bg-white border border-gray-200 hover:bg-gray-50 text-ink text-sm font-medium rounded-lg transition-colors flex items-center gap-2 shadow-sm"
                  >
                    <FileText className="w-4 h-4 text-accent" />
                    Descargar Recibo General
                  </button>
                )}
                {Math.max(order.total_amount - (order.amount_paid || 0), 0) > 0 && (
                  <button
                    onClick={() => setIsPaymentModalOpen(true)}
                    className="px-4 py-2 bg-accent hover:bg-accent-hover text-white text-sm font-medium rounded-lg transition-colors"
                  >
                    Registrar Pago
                  </button>
                )}
              </div>
            </div>

            <div className="bg-gray-50 rounded-xl p-4 mb-6">
              <div className="flex justify-between text-[13px] mb-2">
                <span className="text-gray-500">Monto Pagado</span>
                <span className="font-medium text-ink">
                  {new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(order.amount_paid || 0)}
                </span>
              </div>
              <div className="w-full bg-gray-200 rounded-full h-2 mb-2 overflow-hidden">
                <div 
                  className="bg-accent h-2 rounded-full transition duration-500"
                  style={{ width: `${order.total_amount > 0 ? Math.min(((order.amount_paid || 0) / order.total_amount) * 100, 100) : 100}%` }}
                />
              </div>
              <div className="flex justify-between text-[13px] mt-2 border-t border-gray-200/60 pt-2">
                <span className="text-gray-600 font-medium">Saldo Pendiente</span>
                <span className="font-bold text-ink">
                  {new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(
                    Math.max(order.total_amount - (order.amount_paid || 0), 0)
                  )}
                </span>
              </div>
            </div>

            <div className="space-y-4">
              <h4 className="text-[13px] font-semibold text-gray-700">Historial de Pagos</h4>
              {order.sales_order_payments?.length === 0 && (
                <p className="text-sm text-gray-500 italic">No hay pagos registrados.</p>
              )}
              {order.sales_order_payments?.map((payment: any) => (
                <div key={payment.id} className="border border-gray-100 rounded-xl p-4 bg-white shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-2 mb-1">
                      <span className="font-semibold text-gray-900">{payment.is_manual_settlement ? 'Registro manual' : payment.payment_method === 'CASH' ? 'Efectivo' : 'Transferencia'}</span>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide ${
                        payment.status === 'APPROVED' ? 'bg-green-100 text-green-700' :
                        payment.status === 'REJECTED' ? 'bg-red-100 text-red-700' :
                        'bg-yellow-100 text-yellow-700'
                      }`}>
                        {payment.status === 'APPROVED' ? 'Aprobado' : payment.status === 'REJECTED' ? 'Rechazado' : 'Pendiente'}
                      </span>
                    </div>
                    <p className="text-[13px] text-gray-500">
                      {format(new Date(payment.created_at), "d MMM, yyyy HH:mm", { locale: es })}
                      {payment.created_by_user && ` • Por ${payment.created_by_user.email}`}
                    </p>
                    {payment.evidence_path && (
                      <a href={`${supabase.storage.from('payment-evidence').getPublicUrl(payment.evidence_path).data.publicUrl}`} target="_blank" rel="noreferrer" className="text-[12px] text-blue-600 hover:underline mt-1 inline-block">
                        Ver comprobante
                      </a>
                    )}
                    {payment.comments && (
                      <p className="text-[12px] text-red-600 mt-1 italic">"{payment.comments}"</p>
                    )}
                  </div>
                  
                  <div className="flex items-center gap-4">
                    <span className="text-[16px] font-bold text-gray-900">
                      {new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(payment.amount)}
                    </span>
                    
                    {payment.status === 'PENDING' && currentUserProfile?.user_type === 'ADMIN' && (
                      <div className="flex gap-2">
                        <button onClick={() => handleApprovePayment(payment.id)} className="px-3 py-1.5 bg-green-50 text-green-700 hover:bg-green-100 rounded-lg text-sm font-medium">
                          Aprobar
                        </button>
                        <button onClick={() => handleRejectPaymentClick(payment.id)} className="px-3 py-1.5 bg-red-50 text-red-700 hover:bg-red-100 rounded-lg text-sm font-medium">
                          Rechazar
                        </button>
                      </div>
                    )}

                    {payment.status === 'APPROVED' && (
                      <button onClick={() => handleDownloadReceipt(payment)} className="text-[13px] text-accent hover:underline font-medium">
                        Descargar Recibo
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

      <Modal isOpen={isPaymentModalOpen} onClose={() => setIsPaymentModalOpen(false)} title="Registrar Pago">
        <form onSubmit={handleRegisterPayment} className="space-y-4">
          
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Método de Pago</label>
            <div className="flex gap-4">
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="paymentMethod"
                  value="CASH"
                  checked={paymentMethod === 'CASH'}
                  onChange={() => setPaymentMethod('CASH')}
                  className="text-accent focus:ring-accent"
                />
                <span className="text-sm">Efectivo (Automático)</span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="paymentMethod"
                  value="TRANSFER"
                  checked={paymentMethod === 'TRANSFER'}
                  onChange={() => setPaymentMethod('TRANSFER')}
                  className="text-accent focus:ring-accent"
                />
                <span className="text-sm">Transferencia</span>
              </label>
            </div>
          </div>

          {paymentMethod === 'CASH' && (
            <p className="text-sm text-gray-600 mb-4 bg-gray-50 p-3 rounded-lg border border-gray-200">
              Al registrar un pago en efectivo, este quedará <strong>aprobado automáticamente</strong> y se descontará del saldo del pedido de forma inmediata.
            </p>
          )}

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Monto Cobrado *</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">$</span>
              <input
                type="number"
                step="0.01"
                min="0.01"
                max={Math.max(order.total_amount - (order.amount_paid || 0), 0)}
                required
                value={paymentAmount}
                onChange={(e) => setPaymentAmount(e.target.value)}
                className="pl-8 w-full px-4 py-2 bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-4 focus:ring-accent/15 focus:border-accent"
              />
            </div>
            <p className="text-xs text-gray-500 mt-1">Saldo pendiente: ${Math.max(order.total_amount - (order.amount_paid || 0), 0).toFixed(2)}</p>
          </div>

          {paymentMethod === 'TRANSFER' && (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                Comprobante (Transferencia) *
              </label>
              <ImageUpload
                onChange={setEvidenceFile}
                value={evidenceFile}
                onClear={() => setEvidenceFile(null)}
                accept="image/*,application/pdf"
              />
            </div>
          )}

          <div className="flex justify-end gap-3 pt-4">
            <button
              type="button"
              onClick={() => setIsPaymentModalOpen(false)}
              className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isProcessingPayment}
              className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-accent rounded-lg hover:bg-accent-hover disabled:opacity-50"
            >
              {isProcessingPayment ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Registrar Pago'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal isOpen={isRejectModalOpen} onClose={() => setIsRejectModalOpen(false)} title="Rechazar Pago">
        <form onSubmit={handleConfirmRejectPayment} className="space-y-4">
          <p className="text-sm text-gray-600 mb-2">
            ¿Estás seguro de que deseas rechazar este pago? Puedes dejar un motivo para el cliente.
          </p>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Motivo (Opcional)</label>
            <textarea
              value={rejectComments}
              onChange={(e) => setRejectComments(e.target.value)}
              className="w-full px-4 py-2 bg-gray-50 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-500/20 focus:border-red-500 h-24 resize-none"
              placeholder="Ej. El comprobante está borroso o el monto no coincide."
            />
          </div>
          <div className="flex justify-end gap-3 pt-4">
            <button
              type="button"
              onClick={() => setIsRejectModalOpen(false)}
              className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isProcessingPayment}
              className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 disabled:opacity-50"
            >
              {isProcessingPayment ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Confirmar Rechazo'}
            </button>
          </div>
        </form>
      </Modal>

      <AddProductToOrderModal
        isOpen={isAddProductModalOpen}
        onClose={() => setIsAddProductModalOpen(false)}
        orderId={order.id}
        onProductAdded={() => fetchOrder(order.id)}
      />
    </div>
  );
};
