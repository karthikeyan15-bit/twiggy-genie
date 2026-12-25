import React from 'react';
import { Clock, Package, RefreshCw, XCircle } from 'lucide-react';

const STAGES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

export default function OrdersDrawer({ orders, onRefresh, onCancel }) {
  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="px-4 py-2.5 border-b border-indigo-100 flex items-center justify-between bg-gradient-to-r from-indigo-50/70 to-purple-50/70">
        <span className="text-xs font-semibold text-indigo-800">
          {orders.length} order{orders.length === 1 ? '' : 's'}
        </span>
        <button
          type="button"
          onClick={onRefresh}
          className="text-xs text-indigo-600 hover:text-indigo-800 font-medium flex items-center gap-1"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {orders.length === 0 ? (
          <div className="text-center py-10 space-y-2">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-indigo-100 to-purple-100 flex items-center justify-center mx-auto">
              <Package className="w-6 h-6 text-indigo-500" />
            </div>
            <p className="text-xs text-[#475569]">No active or past orders yet.</p>
          </div>
        ) : (
          orders.map((o) => {
            const isCancelled = o.status === 'CANCELLED';
            const canCancel = o.status === 'PLACED' || o.status === 'ACCEPTED';
            const stageIdx = STAGES.indexOf(o.status);

            return (
              <div
                key={o.order_id}
                className="p-3 rounded-xl border border-indigo-100 bg-gradient-to-br from-white to-indigo-50/40 shadow-sm space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-mono font-bold text-[#0F172A]">{o.order_id}</div>
                    <div className="text-[11px] text-[#475569]">{o.restaurant_name}</div>
                  </div>
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                      isCancelled
                        ? 'bg-rose-100 text-rose-700 border border-rose-200'
                        : o.status === 'DELIVERED'
                        ? 'bg-emerald-100 text-emerald-700 border border-emerald-200'
                        : 'bg-indigo-100 text-indigo-700 border border-indigo-200'
                    }`}
                  >
                    {o.status.replace(/_/g, ' ')}
                  </span>
                </div>

                <div className="text-[11px] text-[#0F172A] space-y-0.5">
                  {o.items.map((it, idx) => (
                    <div key={idx} className="flex justify-between">
                      <span>{it.quantity}× {it.dish_name}</span>
                      <span className="text-[#475569]">₹{it.unit_price * it.quantity}</span>
                    </div>
                  ))}
                  <div className="pt-1 border-t border-indigo-100 flex justify-between font-bold text-indigo-900">
                    <span>Total</span>
                    <span>₹{o.total_amount}</span>
                  </div>
                </div>

                {!isCancelled && (
                  <div className="flex items-center gap-1 pt-1">
                    {STAGES.map((st, idx) => {
                      const active = idx <= stageIdx;
                      return (
                        <div key={st} className="flex-1 flex flex-col items-center gap-1">
                          <div className="flex items-center w-full gap-1">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                active ? 'bg-gradient-to-r from-orange-500 to-pink-500' : 'bg-slate-200'
                              }`}
                            />
                            <div
                              className={`h-1.5 flex-1 rounded-full ${
                                active ? 'bg-gradient-to-r from-orange-400 to-pink-500' : 'bg-slate-200'
                              }`}
                            />
                          </div>
                          <span className="text-[8.5px] font-medium text-[#475569] truncate max-w-full">
                            {st === 'OUT_FOR_DELIVERY' ? 'EN ROUTE' : st}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="flex items-center justify-between pt-1">
                  <span className="text-[11px] text-indigo-700 font-medium flex items-center gap-1">
                    <Clock className="w-3 h-3" />
                    ETA {o.eta_mins}m
                  </span>
                  {canCancel && (
                    <button
                      type="button"
                      onClick={() => onCancel(o.order_id)}
                      className="px-2.5 py-1 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-[11px] font-semibold text-rose-700 flex items-center gap-1"
                    >
                      <XCircle className="w-3 h-3" />
                      Cancel Order
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
