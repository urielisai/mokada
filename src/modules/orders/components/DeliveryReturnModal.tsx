import { useEffect, useMemo, useState } from 'react';
import { Loader2, Minus, PackageX, Plus, RotateCcw } from 'lucide-react';
import { Modal } from '../../../components/ui/Modal';
import type { DeliveryReturnItemInput } from '../services/orders.service';
import type { DeliverableOrderItem } from './DeliverySignatureModal';

const formatMoney = (amount: number) =>
  new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(amount || 0));

export const DeliveryReturnModal = ({
  isOpen,
  onClose,
  onConfirm,
  saving,
  items,
  amountPaid,
}: {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (returnedItems: DeliveryReturnItemInput[], reason: string) => Promise<void>;
  saving: boolean;
  items: DeliverableOrderItem[];
  amountPaid: number;
}) => {
  const [returnQuantities, setReturnQuantities] = useState<Record<string, number>>({});
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setReturnQuantities({});
    setReason('');
  }, [isOpen]);

  const summary = useMemo(() => {
    let originalTotal = 0;
    let returnedTotal = 0;
    let returnedUnits = 0;
    let remainingUnits = 0;
    const returnedItems: DeliveryReturnItemInput[] = [];

    for (const item of items) {
      const qty = Number(item.quantity || 0);
      const unitPrice = Number(item.unit_price || 0);
      const retQty = Math.min(Math.max(Number(returnQuantities[item.id] || 0), 0), qty);
      const keptQty = qty - retQty;

      originalTotal += Math.round(qty * unitPrice * 100) / 100;
      returnedTotal += Math.round(retQty * unitPrice * 100) / 100;
      returnedUnits += retQty;
      remainingUnits += keptQty;

      if (retQty > 0) {
        returnedItems.push({ item_id: item.id, return_quantity: retQty });
      }
    }

    const adjustedTotal = Math.max(Math.round((originalTotal - returnedTotal) * 100) / 100, 0);
    const paid = Number(amountPaid || 0);
    const remainingBalance = Math.max(Math.round((adjustedTotal - paid) * 100) / 100, 0);
    const allReturned = items.length > 0 && remainingUnits <= 0;
    const belowPaid = returnedUnits > 0 && adjustedTotal < paid - 0.01;

    return {
      originalTotal,
      returnedTotal,
      returnedUnits,
      remainingUnits,
      adjustedTotal,
      remainingBalance,
      returnedItems,
      allReturned,
      belowPaid,
    };
  }, [amountPaid, items, returnQuantities]);

  const setItemReturnQty = (itemId: string, nextQty: number, maxQty: number) => {
    const clamped = Math.min(Math.max(Math.trunc(nextQty), 0), maxQty);
    setReturnQuantities((prev) => ({ ...prev, [itemId]: clamped }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (summary.returnedUnits <= 0 || summary.allReturned || summary.belowPaid) return;
    await onConfirm(summary.returnedItems, reason.trim());
  };

  return (
    <Modal isOpen={isOpen} onClose={saving ? () => {} : onClose} title="Devolución de productos en entrega" size="lg">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-[12px] text-amber-900">
          Usa esta opción cuando el cliente devolvió mercancía en buen estado al momento de la entrega. Las piezas devueltas se <strong>reintegran al inventario</strong> y se <strong>descuentan del total y saldo pendiente</strong> del pedido.
        </div>

        <div className="max-h-72 space-y-2.5 overflow-y-auto pr-1">
          {items.map((item) => {
            const maxQty = Number(item.quantity || 0);
            const retQty = Math.min(Math.max(Number(returnQuantities[item.id] || 0), 0), maxQty);
            const keptQty = maxQty - retQty;

            return (
              <div
                key={item.id}
                className={`rounded-xl border p-3 transition-colors ${
                  retQty > 0 ? 'border-amber-300 bg-amber-50/70' : 'border-gray-200 bg-white'
                }`}
              >
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="text-[14px] font-medium text-ink">{item.products?.name || 'Producto'}</p>
                    <p className="text-[12px] text-muted">
                      {item.products?.code || 'S/C'} · {formatMoney(item.unit_price)} c/u · Cantidad actual: {maxQty}
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-2 sm:justify-end">
                    <span className="text-[12px] font-medium text-muted">Devuelve:</span>
                    <div className="flex items-center rounded-lg border border-gray-200 bg-white">
                      <button
                        type="button"
                        disabled={saving || retQty <= 0}
                        onClick={() => setItemReturnQty(item.id, retQty - 1, maxQty)}
                        className="flex h-9 w-9 items-center justify-center text-gray-600 hover:bg-gray-100 disabled:opacity-40"
                        aria-label="Disminuir cantidad devuelta"
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <span className="w-9 text-center text-[14px] font-semibold text-ink tabular-nums">
                        {retQty}
                      </span>
                      <button
                        type="button"
                        disabled={saving || retQty >= maxQty}
                        onClick={() => setItemReturnQty(item.id, retQty + 1, maxQty)}
                        className="flex h-9 w-9 items-center justify-center text-gray-600 hover:bg-gray-100 disabled:opacity-40"
                        aria-label="Aumentar cantidad devuelta"
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => setItemReturnQty(item.id, retQty === maxQty ? 0 : maxQty, maxQty)}
                      className="inline-flex h-9 items-center gap-1 rounded-lg border border-gray-200 bg-white px-2.5 text-[12px] font-medium text-ink hover:bg-gray-100"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      {retQty === maxQty ? '0' : 'Todas'}
                    </button>
                  </div>
                </div>

                {retQty > 0 && (
                  <p className="mt-2 text-[12px] font-medium text-amber-800">
                    Quedan {keptQty} pza(s) en el pedido · Reingresan {retQty} pza(s) al almacén (−{formatMoney(retQty * item.unit_price)})
                  </p>
                )}
              </div>
            );
          })}
        </div>

        <label className="block text-[13px] font-medium text-ink">
          Motivo de la devolución (opcional)
          <input
            type="text"
            maxLength={300}
            disabled={saving}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Ej. Cliente rechazó pieza en la entrega / llevó menos cantidad"
            className="mt-1 block w-full rounded-lg border border-gray-200 bg-white px-3 py-2.5 text-[14px] outline-none focus:border-accent"
          />
        </label>

        <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 text-[13px] space-y-1.5">
          <div className="flex justify-between text-muted">
            <span>Total actual del pedido</span>
            <span>{formatMoney(summary.originalTotal)}</span>
          </div>
          <div className="flex justify-between font-medium text-amber-700">
            <span>Descuento por devolución ({summary.returnedUnits} pza(s))</span>
            <span>−{formatMoney(summary.returnedTotal)}</span>
          </div>
          <div className="flex justify-between border-t border-gray-200 pt-2 text-[15px] font-bold text-ink">
            <span>Nuevo total del pedido</span>
            <span>{formatMoney(summary.adjustedTotal)}</span>
          </div>
          <div className="flex justify-between text-[13px] text-muted">
            <span>Monto ya pagado</span>
            <span>{formatMoney(amountPaid)}</span>
          </div>
          <div
            className={`flex justify-between text-[14px] font-bold ${
              summary.remainingBalance <= 0.01 ? 'text-emerald-700' : 'text-ink'
            }`}
          >
            <span>Nuevo saldo pendiente</span>
            <span>
              {formatMoney(summary.remainingBalance)}
              {summary.remainingBalance <= 0.01 && summary.returnedUnits > 0 ? ' (Liquidado)' : ''}
            </span>
          </div>
        </div>

        {summary.allReturned && (
          <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] font-medium text-red-700">
            Si el cliente devolvió todos los productos, usa el botón <strong>"Cancelar y reintegrar"</strong> para cancelar el pedido completo.
          </p>
        )}

        {summary.belowPaid && (
          <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] font-medium text-red-700">
            El nuevo total ({formatMoney(summary.adjustedTotal)}) no puede ser menor al monto ya pagado ({formatMoney(amountPaid)}).
          </p>
        )}

        <div className="flex flex-col-reverse gap-3 border-t border-gray-100 pt-4 sm:flex-row sm:justify-end">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="w-full rounded-lg border border-gray-200 px-4 py-2.5 text-[13px] font-medium text-ink hover:bg-gray-50 sm:w-auto"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={saving || summary.returnedUnits <= 0 || summary.allReturned || summary.belowPaid}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-amber-600 px-4 py-2.5 text-[13px] font-semibold text-white hover:bg-amber-700 disabled:opacity-50 sm:w-auto"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <PackageX className="h-4 w-4" />}
            {saving ? 'Aplicando devolución…' : 'Aplicar devolución y ajustar total'}
          </button>
        </div>
      </form>
    </Modal>
  );
};
