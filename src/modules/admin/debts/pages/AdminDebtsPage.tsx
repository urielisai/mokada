import { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ordersService } from '../../../orders/services/orders.service';
import { useRouteScope } from '../../../route-operations/hooks/useRouteScope';
import { supabase } from '../../../../lib/supabase/client';
import { Table, type Column } from '../../../../components/ui/Table';
import { StatusBadge } from '../../../../components/ui/StatusBadge';
import { ConfirmModal } from '../../../../components/ui/ConfirmModal';
import { LoadingState } from '../../../../components/ui/LoadingState';
import { formatCurrency } from '../../../../utils/formatters';
import {
  Wallet,
  AlertTriangle,
  Clock,
  CheckCircle,
  Search,
  ExternalLink,
  ShieldCheck,
  ShieldX,
} from 'lucide-react';
import toast from 'react-hot-toast';

export type DebtFilterTab = 'ALL' | 'PENDING' | 'OVERDUE' | 'PENDING_APPROVAL' | 'PAID';

export const AdminDebtsPage = () => {
  const { matchesRoute } = useRouteScope();
  const [orders, setOrders] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<DebtFilterTab>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const [selectedOrderForAction, setSelectedOrderForAction] = useState<any>(null);
  const [actionType, setActionType] = useState<'APPROVE' | 'REJECT' | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  const fetchDebts = async () => {
    try {
      setIsLoading(true);
      const data = await ordersService.getAllDebts();
      setOrders(data || []);
    } catch (error) {
      console.error('Error fetching debts:', error);
      toast.error('Error al cargar los adeudos.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchDebts();

    const channel = supabase
      .channel('admin_debts_realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sales_orders' }, () => {
        fetchDebts();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sales_order_payments' }, () => {
        fetchDebts();
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });

  const processedOrders = useMemo(() => {
    return orders
      .filter((order) => matchesRoute(order.customer_branches?.route_id))
      .map((order) => {
      const totalCost = Number(order.total_amount || 0);
      const amountPaid = Number(order.amount_paid || 0);
      const remainingBalance = Math.max(totalCost - amountPaid, 0);

      const isCredit = order.payment_type === 'CREDITO';
      const isApproved = order.credit_approval_status === 'APPROVED';
      const isPendingApproval = order.credit_approval_status === 'PENDING';
      const isPaid = remainingBalance <= 0.01;
      const isOverdue =
        isCredit &&
        isApproved &&
        order.status === 'DELIVERED' &&
        !isPaid &&
        order.due_date &&
        order.due_date < todayStr;

      let computedStatus: string = 'PENDING';
      if (isPendingApproval) {
        computedStatus = 'PENDING_APPROVAL';
      } else if (isPaid) {
        computedStatus = 'PAID';
      } else if (isOverdue) {
        computedStatus = 'OVERDUE';
      } else {
        computedStatus = 'PENDING';
      }

      return {
        ...order,
        totalCost,
        amountPaid,
        remainingBalance,
        computedStatus,
        isOverdue,
        isPaid,
        isPendingApproval,
      };
    });
  }, [orders, todayStr, matchesRoute]);

  const filteredOrders = useMemo(() => {
    return processedOrders.filter((order) => {
      if (activeTab === 'PENDING' && (order.isPaid || order.isOverdue || order.isPendingApproval)) {
        return false;
      }
      if (activeTab === 'OVERDUE' && !order.isOverdue) {
        return false;
      }
      if (activeTab === 'PENDING_APPROVAL' && !order.isPendingApproval) {
        return false;
      }
      if (activeTab === 'PAID' && !order.isPaid) {
        return false;
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const customerName = order.customers?.name?.toLowerCase() || '';
        const branchName = order.customer_branches?.name?.toLowerCase() || '';
        const orderId = order.id.toLowerCase();
        return customerName.includes(q) || branchName.includes(q) || orderId.includes(q);
      }

      return true;
    });
  }, [processedOrders, activeTab, searchQuery]);

  const metrics = useMemo(() => {
    let totalToCollect = 0;
    let totalOverdue = 0;
    let totalPendingApprovalCount = 0;
    let totalCollected = 0;

    processedOrders.forEach((o) => {
      totalCollected += o.amountPaid;
      if (!o.isPaid) {
        totalToCollect += o.remainingBalance;
      }
      if (o.isOverdue) {
        totalOverdue += o.remainingBalance;
      }
      if (o.isPendingApproval) {
        totalPendingApprovalCount += 1;
      }
    });

    return { totalToCollect, totalOverdue, totalPendingApprovalCount, totalCollected };
  }, [processedOrders]);

  const handleApproveCredit = async () => {
    if (!selectedOrderForAction) return;
    try {
      setIsProcessing(true);
      await ordersService.approveCreditRequest(selectedOrderForAction.id);
      toast.success('Solicitud de crédito autorizada.');
      setSelectedOrderForAction(null);
      setActionType(null);
      fetchDebts();
    } catch (error) {
      console.error(error);
      toast.error('Ocurrió un error al autorizar el crédito.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleRejectCredit = async () => {
    if (!selectedOrderForAction) return;
    try {
      setIsProcessing(true);
      await ordersService.rejectCreditRequest(selectedOrderForAction.id);
      toast.success('Solicitud de crédito rechazada.');
      setSelectedOrderForAction(null);
      setActionType(null);
      fetchDebts();
    } catch (error) {
      console.error(error);
      toast.error('Ocurrió un error al rechazar la solicitud.');
    } finally {
      setIsProcessing(false);
    }
  };

  const columns: Column<any>[] = [
    {
      header: 'Cliente / Sucursal',
      cell: (item) => (
        <div>
          <p className="font-semibold text-ink text-sm">{item.customers?.name || 'Cliente'}</p>
          <p className="text-[12px] text-muted">
            {item.customer_branches?.name ? `Sucursal: ${item.customer_branches.name}` : 'Sucursal Principal'}
          </p>
        </div>
      ),
    },
    {
      header: 'Pedido',
      cell: (item) => (
        <Link
          to={`/orders/${item.id}`}
          className="inline-flex items-center gap-1 text-[13px] font-semibold text-accent hover:underline"
        >
          #{item.id.slice(0, 8)}
          <ExternalLink className="h-3 w-3" />
        </Link>
      ),
    },
    {
      header: 'Modalidad / Plazo',
      cell: (item) => (
        <div>
          <span className="text-xs font-semibold text-ink">
            {item.payment_type === 'CREDITO' ? `Crédito (${item.credit_term_days || 15}d)` : 'Contado'}
          </span>
          {item.due_date ? (
            <p className="text-[11px] text-muted">Límite: {item.due_date}</p>
          ) : item.payment_type === 'CREDITO' && item.status !== 'CANCELLED' && item.credit_approval_status !== 'REJECTED' ? (
            <p className="text-[11px] text-muted">Inicia al entregar</p>
          ) : null}
        </div>
      ),
    },
    {
      header: 'Monto Total',
      cell: (item) => <span className="font-medium text-ink">{formatCurrency(item.totalCost)}</span>,
      className: 'text-right',
    },
    {
      header: 'Abonado',
      cell: (item) => <span className="font-medium text-ink">{formatCurrency(item.amountPaid)}</span>,
      className: 'text-right',
    },
    {
      header: 'Saldo Pendiente',
      cell: (item) => (
        <span className="font-semibold text-ink">
          {formatCurrency(item.remainingBalance)}
        </span>
      ),
      className: 'text-right',
    },
    {
      header: 'Estado',
      cell: (item) => <StatusBadge status={item.computedStatus} />,
    },
    {
      header: 'Acciones',
      cell: (item) => {
        if (item.isPendingApproval) {
          return (
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setSelectedOrderForAction(item);
                  setActionType('APPROVE');
                }}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-50 px-2.5 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-100"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                Aprobar
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedOrderForAction(item);
                  setActionType('REJECT');
                }}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-red-50 px-2.5 text-xs font-semibold text-red-700 transition-colors hover:bg-red-100"
              >
                <ShieldX className="h-3.5 w-3.5" />
                Rechazar
              </button>
            </div>
          );
        }
        return (
          <Link
            to={`/orders/${item.id}`}
            className="inline-flex h-8 items-center rounded-lg border border-gray-300 bg-white px-3 text-xs font-semibold text-ink transition-colors hover:bg-gray-50"
          >
            Ver Detalle
          </Link>
        );
      },
      className: 'text-right',
    },
  ];

  if (isLoading && !orders.length) return <LoadingState message="Cargando adeudos..." />;

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-[26px] font-bold tracking-tight text-ink sm:text-[28px]">
          Adeudos y Crédito
        </h2>
        <p className="text-[14px] text-muted sm:text-[15px]">
          Gestión de cuentas por cobrar, solicitudes de crédito y saldos.
        </p>
      </div>

      {/* Metric Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-gray-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
              Total por Cobrar
            </span>
            <div className="p-2 text-ink">
              <Wallet className="h-5 w-5" />
            </div>
          </div>
          <p className="mt-3 text-2xl font-bold tracking-tight text-ink">
            {formatCurrency(metrics.totalToCollect)}
          </p>
        </div>

        <div className="rounded-lg border border-gray-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
              Adeudos Vencidos
            </span>
            <div className="p-2 text-ink">
              <AlertTriangle className="h-5 w-5" />
            </div>
          </div>
          <p className="mt-3 text-2xl font-bold tracking-tight text-ink">
            {formatCurrency(metrics.totalOverdue)}
          </p>
        </div>

        <div className="rounded-lg border border-gray-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
              Por Autorizar
            </span>
            <div className="p-2 text-ink">
              <Clock className="h-5 w-5" />
            </div>
          </div>
          <p className="mt-3 text-2xl font-bold tracking-tight text-ink">
            {metrics.totalPendingApprovalCount} Solicitudes
          </p>
        </div>

        <div className="rounded-lg border border-gray-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">
              Total Cobrado
            </span>
            <div className="p-2 text-ink">
              <CheckCircle className="h-5 w-5" />
            </div>
          </div>
          <p className="mt-3 text-2xl font-bold tracking-tight text-ink">
            {formatCurrency(metrics.totalCollected)}
          </p>
        </div>
      </div>

      {/* Controls & Search */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-gray-200 bg-white p-1 shadow-sm">
          <button
            type="button"
            onClick={() => setActiveTab('ALL')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
              activeTab === 'ALL' ? 'bg-accent text-white shadow-sm' : 'text-muted hover:text-ink'
            }`}
          >
            Todos ({processedOrders.length})
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('PENDING')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
              activeTab === 'PENDING' ? 'bg-accent text-white shadow-sm' : 'text-muted hover:text-ink'
            }`}
          >
            Pendientes
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('OVERDUE')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
              activeTab === 'OVERDUE' ? 'bg-accent text-white shadow-sm' : 'text-muted hover:text-ink'
            }`}
          >
            Retrasados
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('PENDING_APPROVAL')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
              activeTab === 'PENDING_APPROVAL' ? 'bg-accent text-white shadow-sm' : 'text-muted hover:text-ink'
            }`}
          >
            Por Aprobar ({metrics.totalPendingApprovalCount})
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('PAID')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
              activeTab === 'PAID' ? 'bg-accent text-white shadow-sm' : 'text-muted hover:text-ink'
            }`}
          >
            Pagados
          </button>
        </div>

        <label className="flex h-11 w-full items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 shadow-sm focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/15 sm:w-72">
          <Search className="h-4 w-4 text-muted" />
          <input
            type="text"
            placeholder="Buscar por cliente, sucursal o pedido..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none"
          />
        </label>
      </div>

      {/* Table */}
      <Table
        data={filteredOrders}
        columns={columns}
        isLoading={isLoading}
        isEmpty={filteredOrders.length === 0}
        emptyTitle="Sin registros de adeudos"
        emptyMessage="No se encontraron registros que coincidan con los filtros seleccionados."
      />

      <ConfirmModal
        isOpen={!!selectedOrderForAction}
        onClose={() => {
          setSelectedOrderForAction(null);
          setActionType(null);
        }}
        onConfirm={actionType === 'APPROVE' ? handleApproveCredit : handleRejectCredit}
        title={actionType === 'APPROVE' ? 'Autorizar Crédito' : 'Rechazar Crédito'}
        message={
          selectedOrderForAction
            ? `¿Deseas ${actionType === 'APPROVE' ? 'autorizar' : 'rechazar'} la solicitud de crédito a ${
                selectedOrderForAction.credit_term_days || 15
              } días para el pedido #${selectedOrderForAction.id.slice(0, 8)} de ${
                selectedOrderForAction.customers?.name || 'Cliente'
              }?${actionType === 'APPROVE' ? ' El plazo comenzará a partir del día en que se entregue el pedido.' : ''}`
            : ''
        }
        isPending={isProcessing}
      />
    </div>
  );
};
