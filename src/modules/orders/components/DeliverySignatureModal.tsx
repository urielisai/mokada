import { useEffect, useMemo, useRef, useState } from 'react';
import { Eraser, Minus, PackageX, PenLine, Plus, RotateCcw } from 'lucide-react';
import { Modal } from '../../../components/ui/Modal';
import type { DeliveryReturnItemInput } from '../services/orders.service';

export interface DeliverableOrderItem {
  id: string;
  quantity: number;
  unit_price: number;
  subtotal: number;
  products?: { name?: string | null; code?: string | null } | null;
}

const formatMoney = (amount: number) =>
  new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(Number(amount || 0));

export const DeliverySignatureModal = ({
  isOpen,
  onClose,
  onConfirm,
  saving,
  items = [],
  amountPaid = 0,
  allowDeliveryReturns = true,
}: {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (
    name: string,
    signature: Blob,
    returnedItems: DeliveryReturnItemInput[],
    returnReason: string,
  ) => Promise<void>;
  saving: boolean;
  items?: DeliverableOrderItem[];
  amountPaid?: number;
  allowDeliveryReturns?: boolean;
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [hasStroke, setHasStroke] = useState(false);
  const [recipientName, setRecipientName] = useState('');
  const [showReturnsEditor, setShowReturnsEditor] = useState(false);
  const [returnQuantities, setReturnQuantities] = useState<Record<string, number>>({});
  const [returnReason, setReturnReason] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setHasStroke(false);
    setRecipientName('');
    setShowReturnsEditor(false);
    setReturnQuantities({});
    setReturnReason('');
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (canvas && context) {
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.strokeStyle = '#1D1D1F';
      context.lineWidth = 3;
      context.lineCap = 'round';
      context.lineJoin = 'round';
    }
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
    const remainingBalance = Math.max(Math.round((adjustedTotal - Number(amountPaid || 0)) * 100) / 100, 0);
    const allReturned = items.length > 0 && remainingUnits <= 0;
    const belowPaid = returnedUnits > 0 && adjustedTotal < Number(amountPaid || 0) - 0.01;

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

  const point = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const bounds = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - bounds.left) * canvas.width) / bounds.width,
      y: ((event.clientY - bounds.top) * canvas.height) / bounds.height,
    };
  };

  const clear = () => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (canvas && context) {
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      setHasStroke(false);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!recipientName.trim() || !hasStroke || summary.allReturned || summary.belowPaid) return;
    const blob = await new Promise<Blob | null>((resolve) => canvasRef.current?.toBlob(resolve, 'image/png'));
    if (blob) {
      await onConfirm(recipientName.trim(), blob, summary.returnedItems, returnReason.trim());
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={saving ? () => {} : onClose} title="Firma de recibido" size="lg">
      <form onSubmit={submit} className="space-y-4">
        {allowDeliveryReturns && items.length > 0 && (
          <div className="rounded-xl border border-gray-200 bg-gray-50/70 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <PackageX className="h-4 w-4 text-amber-600" />
                <span className="text-[13px] font-semibold text-ink">
                  ¿El cliente devuelve algún producto en esta entrega?
                </span>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  if (showReturnsEditor) {
                    setReturnQuantities({});
                    setReturnReason('');
                  }
                  setShowReturnsEditor((prev) => !prev);
                }}
                className="text-[12px] font-semibold text-accent hover:underline"
              >
                {showReturnsEditor ? 'Entregar pedido completo' : 'Registrar devolución'}
              </button>
            </div>

            {showReturnsEditor && (
              <div className="space-y-3 pt-1">
                <p className="text-[12px] text-muted">
                  Indica cuántas piezas devuelve el cliente. Se descontarán del total del pedido y volverán al inventario.
                </p>

                <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
                  {items.map((item) => {
                    const maxQty = Number(item.quantity || 0);
                    const retQty = Math.min(Math.max(Number(returnQuantities[item.id] || 0), 0), maxQty);
                    const keptQty = maxQty - retQty;

                    return (
                      <div
                        key={item.id}
                        className={`rounded-lg border p-2.5 transition-colors ${
                          retQty > 0 ? 'border-amber-300 bg-amber-50/70' : 'border-gray-200 bg-white'
                        }`}
                      >
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <div className="min-w-0">
                            <p className="truncate text-[13px] font-medium text-ink">
                              {item.products?.name || 'Producto'}
                            </p>
                            <p className="text-[11px] text-muted">
                              {item.products?.code || 'S/C'} · {formatMoney(item.unit_price)} c/u · Pedido: {maxQty}
                            </p>
                          </div>

                          <div className="flex items-center justify-between gap-2 sm:justify-end">
                            <span className="text-[11px] font-medium text-muted">Devuelve:</span>
                            <div className="flex items-center rounded-lg border border-gray-200 bg-white">
                              <button
                                type="button"
                                disabled={saving || retQty <= 0}
                                onClick={() => setItemReturnQty(item.id, retQty - 1, maxQty)}
                                className="flex h-8 w-8 items-center justify-center text-gray-600 hover:bg-gray-100 disabled:opacity-40"
                                aria-label="Disminuir cantidad devuelta"
                              >
                                <Minus className="h-3.5 w-3.5" />
                              </button>
                              <span className="w-8 text-center text-[13px] font-semibold text-ink tabular-nums">
                                {retQty}
                              </span>
                              <button
                                type="button"
                                disabled={saving || retQty >= maxQty}
                                onClick={() => setItemReturnQty(item.id, retQty + 1, maxQty)}
                                className="flex h-8 w-8 items-center justify-center text-gray-600 hover:bg-gray-100 disabled:opacity-40"
                                aria-label="Aumentar cantidad devuelta"
                              >
                                <Plus className="h-3.5 w-3.5" />
                              </button>
                            </div>
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => setItemReturnQty(item.id, retQty === maxQty ? 0 : maxQty, maxQty)}
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-gray-200 bg-white px-2 text-[11px] font-medium text-ink hover:bg-gray-100"
                              title={retQty === maxQty ? 'Conservar todas' : 'Devolver todas las piezas'}
                            >
                              <RotateCcw className="h-3 w-3" />
                              {retQty === maxQty ? '0' : 'Todas'}
                            </button>
                          </div>
                        </div>

                        {retQty > 0 && (
                          <p className="mt-1.5 text-[11px] font-medium text-amber-800">
                            Se entregan {keptQty} pza(s) · Se devuelven {retQty} pza(s) (−{formatMoney(retQty * item.unit_price)})
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>

                {summary.returnedUnits > 0 && (
                  <>
                    <label className="block text-[12px] font-medium text-ink">
                      Motivo de la devolución (opcional)
                      <input
                        type="text"
                        maxLength={300}
                        disabled={saving}
                        value={returnReason}
                        onChange={(e) => setReturnReason(e.target.value)}
                        placeholder="Ej. Cliente no requirió todas las piezas / no coincidió medida"
                        className="mt-1 block w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-[13px] outline-none focus:border-accent"
                      />
                    </label>

                    <div className="rounded-lg border border-gray-200 bg-white p-3 text-[12px] space-y-1">
                      <div className="flex justify-between text-muted">
                        <span>Total original</span>
                        <span>{formatMoney(summary.originalTotal)}</span>
                      </div>
                      <div className="flex justify-between font-medium text-amber-700">
                        <span>Devolución ({summary.returnedUnits} pza(s))</span>
                        <span>−{formatMoney(summary.returnedTotal)}</span>
                      </div>
                      <div className="flex justify-between border-t border-gray-100 pt-1.5 text-[13px] font-bold text-ink">
                        <span>Nuevo total a cobrar</span>
                        <span>{formatMoney(summary.adjustedTotal)}</span>
                      </div>
                      {Number(amountPaid || 0) > 0 && (
                        <div className="flex justify-between text-emerald-700 font-medium">
                          <span>Nuevo saldo pendiente (pagado: {formatMoney(amountPaid)})</span>
                          <span>{formatMoney(summary.remainingBalance)}</span>
                        </div>
                      )}
                    </div>
                  </>
                )}

                {summary.allReturned && (
                  <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] font-medium text-red-700">
                    Si el cliente devuelve todos los productos del pedido, cierra este diálogo y usa el botón <strong>"Cancelar y reintegrar"</strong>.
                  </p>
                )}

                {summary.belowPaid && (
                  <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[12px] font-medium text-red-700">
                    El nuevo total ({formatMoney(summary.adjustedTotal)}) no puede ser menor al monto ya pagado ({formatMoney(amountPaid)}).
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        <p className="text-[13px] text-muted">
          Pide a la persona que recibe la mercancía que escriba su nombre y firme aquí.
        </p>

        <label className="block text-[13px] font-medium text-ink">
          Nombre de quien recibe
          <input
            required
            minLength={2}
            maxLength={120}
            disabled={saving}
            value={recipientName}
            onChange={(e) => setRecipientName(e.target.value)}
            className="mt-1 block w-full rounded-lg border border-gray-200 px-3 py-2 text-[14px] outline-none focus:border-accent"
          />
        </label>

        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[13px] font-medium">Firma</span>
            <button
              type="button"
              disabled={saving}
              onClick={clear}
              className="flex items-center gap-1 text-[13px] text-accent"
            >
              <Eraser className="h-4 w-4" />
              Borrar firma
            </button>
          </div>
          <canvas
            ref={canvasRef}
            width={600}
            height={200}
            aria-label="Área para firmar de recibido"
            className="block h-[150px] w-full cursor-crosshair touch-none rounded-xl border border-gray-200 bg-white sm:h-[180px]"
            onPointerDown={(event) => {
              if (saving) return;
              const canvas = canvasRef.current!;
              canvas.setPointerCapture(event.pointerId);
              const p = point(event);
              const context = canvas.getContext('2d')!;
              context.beginPath();
              context.moveTo(p.x, p.y);
              drawing.current = true;
            }}
            onPointerMove={(event) => {
              if (!drawing.current) return;
              const p = point(event);
              const context = canvasRef.current!.getContext('2d')!;
              context.lineTo(p.x, p.y);
              context.stroke();
              setHasStroke(true);
            }}
            onPointerUp={() => {
              drawing.current = false;
            }}
            onPointerCancel={() => {
              drawing.current = false;
            }}
          />
          {!hasStroke && (
            <p className="mt-1 text-[12px] text-muted">La firma es obligatoria para confirmar la entrega.</p>
          )}
        </div>

        <div className="flex flex-col-reverse gap-3 border-t border-gray-100 pt-4 sm:flex-row sm:justify-end">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="w-full rounded-lg border border-gray-200 px-4 py-2.5 text-[13px] sm:w-auto"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={
              saving ||
              !hasStroke ||
              recipientName.trim().length < 2 ||
              summary.allReturned ||
              summary.belowPaid
            }
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-[13px] font-medium text-white disabled:opacity-50 sm:w-auto"
          >
            <PenLine className="h-4 w-4" />
            {saving
              ? 'Guardando entrega…'
              : summary.returnedUnits > 0
                ? `Confirmar entrega (${formatMoney(summary.adjustedTotal)})`
                : 'Confirmar entrega'}
          </button>
        </div>
      </form>
    </Modal>
  );
};
