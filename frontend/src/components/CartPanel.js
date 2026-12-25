import React from 'react';
import { AlertTriangle, Clock, Minus, Plus, ShoppingBag, Trash2 } from 'lucide-react';

export default function CartPanel({ cart, onUpdateQty, onClear, onPreview }) {
  const items = cart?.items || [];
  const total = cart?.total_amount || 0;
  const budget = cart?.default_budget || 500;
  const pct = Math.min(100, Math.round((total / Math.max(1, budget)) * 100));
  const isWarning = pct >= 80 && !cart?.budget_exceeded;
  const isOver = Boolean(cart?.budget_exceeded);

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {items.length === 0 ? (
          <div className="text-center py-10 space-y-2">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-orange-100 to-rose-100 flex items-center justify-center mx-auto">
              <ShoppingBag className="w-6 h-6 text-orange-500" />
            </div>
            <p className="text-xs text-[#475569]">
              Your cart is empty. Ask Genie to search safe dishes and add them here.
            </p>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-[#0F172A] truncate">
                {cart.restaurant_name}
              </span>
              <button
                type="button"
                onClick={onClear}
                className="text-xs text-rose-500 hover:text-rose-700 flex items-center gap-1 shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear
              </button>
            </div>

            {cart.is_open === false && (
              <div className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700 font-semibold">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>CLOSED — Restaurant cannot accept orders right now.</span>
              </div>
            )}

            <div className="px-3 py-2 rounded-xl bg-gradient-to-r from-sky-50 to-indigo-50 border border-sky-200 flex items-center justify-between text-xs text-[#0F172A]">
              <span className="flex items-center gap-1.5 font-medium text-sky-800">
                <Clock className="w-3.5 h-3.5 text-sky-600" />
                ETA Breakdown
              </span>
              <span className="font-mono font-semibold text-indigo-700">
                {cart.prep_mins ?? 0}m prep + {cart.travel_mins ?? 0}m travel = {cart.eta_mins}m
              </span>
            </div>

            <div className="space-y-2">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="p-2.5 rounded-xl border border-orange-100 bg-gradient-to-r from-orange-50/60 to-white flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          item.veg_type === 'veg' ? 'bg-emerald-500' : 'bg-rose-500'
                        }`}
                      />
                      <span className="text-xs font-semibold text-[#0F172A] truncate">
                        {item.dish_name}
                      </span>
                    </div>
                    <div className="text-[11px] text-[#475569] mt-0.5">
                      ₹{item.unit_price} × {item.quantity} = <span className="font-semibold text-orange-700">₹{item.line_total}</span>
                      {item.jain_friendly && (
                        <span className="ml-1.5 px-1.5 py-0.2 rounded-full bg-emerald-100 text-emerald-700 text-[10px] font-medium">
                          Jain
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => onUpdateQty(item.dish_id, item.quantity - 1)}
                      className="p-1 rounded-lg border border-orange-200 bg-white hover:bg-orange-50 text-orange-600"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <span className="text-xs font-bold w-5 text-center">{item.quantity}</span>
                    <button
                      type="button"
                      onClick={() => onUpdateQty(item.dish_id, item.quantity + 1)}
                      className="p-1 rounded-lg border border-orange-200 bg-white hover:bg-orange-50 text-orange-600"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="space-y-1.5 pt-2 border-t border-orange-100">
              <div className="flex justify-between text-xs">
                <span className="text-[#475569]">Budget Meter (₹{total} / ₹{budget})</span>
                <span
                  className={`font-bold ${
                    isOver ? 'text-rose-600' : isWarning ? 'text-amber-600' : 'text-emerald-600'
                  }`}
                >
                  {pct}%
                </span>
              </div>
              <div className="h-2.5 bg-slate-100 rounded-full overflow-hidden border border-slate-200">
                <div
                  className={`h-full transition-all rounded-full ${
                    isOver
                      ? 'bg-gradient-to-r from-rose-500 to-red-600'
                      : isWarning
                      ? 'bg-gradient-to-r from-amber-400 to-orange-500'
                      : 'bg-gradient-to-r from-emerald-400 to-teal-500'
                  }`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>

            {cart.requires_high_value_confirm && (
              <div className="flex items-start gap-1.5 text-[11px] text-[#8A5000] bg-[#FFF8E6] border border-[#F2D58A] rounded-lg p-2">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#C87300]" />
                <span>Total exceeds ₹2,000 — requires explicit high-value confirmation.</span>
              </div>
            )}
          </>
        )}
      </div>

      {items.length > 0 && (
        <div className="p-3 border-t border-orange-100 bg-white">
          <button
            type="button"
            disabled={cart.is_open === false}
            onClick={onPreview}
            className="w-full py-2.5 rounded-xl bg-gradient-to-r from-[#F97316] to-[#EC4899] hover:opacity-95 disabled:opacity-40 text-white text-xs font-semibold shadow-sm transition"
          >
            Preview Checkout (₹{total})
          </button>
        </div>
      )}
    </div>
  );
}
