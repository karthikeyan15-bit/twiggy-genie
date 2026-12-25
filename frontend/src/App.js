import React, { useEffect, useState } from 'react';
import {
  LogOut,
  MapPin,
  Package,
  ShieldCheck,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { api, getToken, setToken } from './api';
import AuthModal from './components/AuthModal';
import ChatPane from './components/ChatPane';
import CartPanel from './components/CartPanel';
import OrdersDrawer from './components/OrdersDrawer';

const INITIAL_MSG = {
  role: 'assistant',
  content:
    "Hi! Tell me what you're craving — I'll match your diet, avoid your allergens, and show a summary before placing any order.",
};

export default function App() {
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(false);

  const [messages, setMessages] = useState([INITIAL_MSG]);
  const [streamingText, setStreamingText] = useState('');
  const [liveToolStatus, setLiveToolStatus] = useState('');
  const [pendingPreview, setPendingPreview] = useState(null);
  const [cart, setCart] = useState(null);
  const [orders, setOrders] = useState([]);
  const [inspectorTab, setInspectorTab] = useState('cart');
  const [loading, setLoading] = useState(false);
  const [mcpProvider, setMcpProvider] = useState(() => {
    const p = new URLSearchParams(window.location.search).get('oauth_connected');
    return p === 'zomato' ? 'zomato' : 'twiggy';
  });

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.has('oauth_connected')) {
      params.delete('oauth_connected');
      const qs = params.toString();
      window.history.replaceState({}, '', qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
    }
  }, []);

  async function refreshState() {
    try {
      const [c, o] = await Promise.all([api.getCart(), api.listOrders()]);
      setCart(c);
      setOrders(o);
    } catch {
      // ignore initial errors
    }
  }

  useEffect(() => {
    const tok = getToken();
    if (!tok) {
      setAuthReady(true);
      return;
    }
    api
      .me()
      .then((u) => {
        setUser(u);
        return refreshState();
      })
      .catch(() => setToken(null))
      .finally(() => setAuthReady(true));
  }, []);

  useEffect(() => {
    if (!user) return undefined;
    const id = setInterval(() => {
      api.listOrders().then(setOrders).catch(() => {});
    }, 5000);
    return () => clearInterval(id);
  }, [user]);

  function handleAuthSuccess(u) {
    setUser(u);
    setShowProfileModal(false);
    setMessages([INITIAL_MSG]);
    setStreamingText('');
    setPendingPreview(null);
    refreshState();
  }

  function handleLogout() {
    setToken(null);
    setUser(null);
    setCart(null);
    setOrders([]);
  }

  async function handleSend(text, extra = {}) {
    const historySnapshot = messages.map((m) => ({ role: m.role, content: m.content }));
    setMessages((prev) => [...prev, { role: 'user', content: text }]);
    setLoading(true);
    setStreamingText('');
    setLiveToolStatus('Finding best options...');

    try {
      await api.streamChat(
        {
          message: text,
          history: historySnapshot,
          mcp_provider: mcpProvider,
          ...extra,
        },
        (eventName, data) => {
          if (eventName === 'tool_call') {
            setLiveToolStatus(`Checking ${data.tool.replace(/_/g, ' ')}...`);
          } else if (eventName === 'token') {
            setStreamingText((prev) => prev + (data.content || ''));
          } else if (eventName === 'cart_updated') {
            setCart(data.cart);
            if (data.cart?.items?.length > 0) setInspectorTab('cart');
          } else if (eventName === 'order_placed') {
            setPendingPreview(null);
            setInspectorTab('orders');
            refreshState();
          } else if (eventName === 'done') {
            setStreamingText('');
            setMessages((prev) => [
              ...prev,
              {
                role: 'assistant',
                content: data.reply,
                toolTrace: data.tool_trace || [],
                hasPreview: Boolean(data.preview),
                zomatoCart: data.zomato_cart || null,
                zomatoPayment: data.zomato_payment || null,
              },
            ]);
            if (data.cart) setCart(data.cart);
            setPendingPreview(data.preview || null);
            if (data.order) {
              setPendingPreview(null);
              setInspectorTab('orders');
              refreshState();
            }
          }
        }
      );
    } catch (err) {
      setStreamingText('');
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: `Error: ${err.message}` },
      ]);
    } finally {
      setStreamingText('');
      setLiveToolStatus('');
      setLoading(false);
    }
  }

  async function handleConfirmPreview(confirmationId, highValueConfirmed) {
    const msg = highValueConfirmed
      ? `Yes, confirm high-value order ${confirmationId}`
      : `Yes, confirm order ${confirmationId}`;
    await handleSend(msg, {
      confirmation_id: confirmationId,
      high_value_confirmed: highValueConfirmed,
    });
  }

  function handleCancelPreview() {
    setPendingPreview(null);
    setMessages((prev) => [
      ...prev,
      { role: 'assistant', content: 'Order preview cancelled. Your items remain in the cart.' },
    ]);
  }

  async function handleUpdateQty(dishId, qty) {
    const updated = await api.updateCartQty(dishId, qty);
    setCart(updated);
    setPendingPreview(null);
  }

  async function handleClearCart() {
    const updated = await api.clearCart();
    setCart(updated);
    setPendingPreview(null);
  }

  async function handleNewChat() {
    setMessages([INITIAL_MSG]);
    setStreamingText('');
    setPendingPreview(null);
    await handleClearCart();
  }

  async function handlePreviewFromCart() {
    try {
      const preview = await api.previewOrder();
      setPendingPreview(preview);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: `Preview blocked: ${err.message}` },
      ]);
    }
  }

  async function handleCancelOrder(orderId) {
    try {
      await api.cancelOrder(orderId);
      refreshState();
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: `Cancel failed: ${err.message}` },
      ]);
    }
  }

  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F5F7FA] text-sm text-[#475569]">
        Loading Twiggy Genie...
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-[#F5F7FA]">
        <AuthModal onSuccess={handleAuthSuccess} />
      </div>
    );
  }

  const latestDelivered = orders.find((o) => o.status === 'DELIVERED') || null;
  const cartCount = cart?.total_items || 0;

  return (
    <div className="h-screen bg-gradient-to-br from-[#FFF7ED] via-[#FFF1F2] to-[#EEF2FF] text-[#0F172A] flex flex-col overflow-hidden">
      {/* Colorful Top Bar */}
      <header className="px-4 py-2.5 bg-white/90 backdrop-blur border-b border-orange-200/70 flex items-center justify-between gap-3 shrink-0 shadow-sm">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-[#F97316] via-[#EC4899] to-[#8B5CF6] flex items-center justify-center text-white shadow-md">
            <Sparkles className="w-4 h-4" />
          </div>
          <span className="text-sm font-extrabold bg-gradient-to-r from-[#EA580C] via-[#DB2777] to-[#7C3AED] bg-clip-text text-transparent tracking-tight">
            Twiggy Genie
          </span>
        </div>

        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setShowProfileModal(true)}
            title="Edit dietary & delivery profile"
            className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-full bg-gradient-to-r from-orange-50 via-rose-50 to-indigo-50 hover:from-orange-100 hover:to-indigo-100 border border-orange-200/80 text-xs transition truncate max-w-[460px]"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span className="font-semibold text-[#0F172A] truncate">{user.name}</span>
            <span className="text-orange-200">|</span>
            <span className="flex items-center gap-1 text-indigo-700 font-medium shrink-0">
              <MapPin className="w-3 h-3 text-rose-500" />
              {user.city}
            </span>
            <span className="uppercase text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700 shrink-0">
              {user.diet}
            </span>
            {user.allergens?.length > 0 && (
              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-700 shrink-0">
                No {user.allergens.join(', ')}
              </span>
            )}
            <span className="text-[11px] font-semibold text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded-full shrink-0">
              ₹{user.default_budget}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setShowProfileModal(true)}
            className="sm:hidden px-2.5 py-1.5 rounded-lg border border-orange-200 bg-white hover:bg-orange-50 text-xs font-medium text-[#0F172A] flex items-center gap-1"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-orange-500" />
            Profile
          </button>

          <button
            type="button"
            onClick={handleLogout}
            className="px-3 py-1.5 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 hover:text-rose-600 text-xs font-medium text-slate-600 flex items-center gap-1.5 transition shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Switch User</span>
          </button>
        </div>
      </header>

      {/* Clean 2-Column Single-Viewport Workspace (Side-by-side from 768px+) */}
      <main className="flex-1 p-3 md:p-4 flex flex-col md:flex-row gap-3 md:gap-4 min-h-0 overflow-hidden">
        <section className="flex-1 min-w-0 min-h-0 h-full">
          <ChatPane
            messages={messages}
            streamingText={streamingText}
            liveToolStatus={liveToolStatus}
            pendingPreview={pendingPreview}
            latestDelivered={latestDelivered}
            mcpProvider={mcpProvider}
            onChangeProvider={setMcpProvider}
            loading={loading}
            onSend={handleSend}
            onConfirmPreview={handleConfirmPreview}
            onCancelPreview={handleCancelPreview}
            onNewChat={handleNewChat}
          />
        </section>

        <aside className="w-full md:w-[330px] lg:w-[370px] shrink-0 bg-white/95 backdrop-blur border border-orange-200/80 rounded-2xl shadow-md flex flex-col h-[280px] md:h-full overflow-hidden">
          <div className="p-1.5 border-b border-orange-100 bg-gradient-to-r from-orange-50 via-rose-50 to-indigo-50 flex gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setInspectorTab('cart')}
              className={`flex-1 py-1.5 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
                inspectorTab === 'cart'
                  ? 'bg-gradient-to-r from-[#F97316] to-[#EC4899] text-white shadow-sm'
                  : 'text-slate-600 hover:text-orange-600'
              }`}
            >
              <ShoppingBag className="w-3.5 h-3.5" />
              <span>Cart</span>
              {cartCount > 0 && (
                <span
                  className={`px-1.5 rounded-full text-[10px] ${
                    inspectorTab === 'cart' ? 'bg-white/25 text-white' : 'bg-orange-500 text-white'
                  }`}
                >
                  {cartCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setInspectorTab('orders')}
              className={`flex-1 py-1.5 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
                inspectorTab === 'orders'
                  ? 'bg-gradient-to-r from-[#6366F1] to-[#8B5CF6] text-white shadow-sm'
                  : 'text-slate-600 hover:text-indigo-600'
              }`}
            >
              <Package className="w-3.5 h-3.5" />
              <span>Orders</span>
              {orders.length > 0 && (
                <span
                  className={`px-1.5 rounded-full text-[10px] ${
                    inspectorTab === 'orders'
                      ? 'bg-white/25 text-white'
                      : 'bg-white border border-indigo-200 text-indigo-700'
                  }`}
                >
                  {orders.length}
                </span>
              )}
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-hidden">
            {inspectorTab === 'cart' ? (
              <CartPanel
                cart={cart}
                onUpdateQty={handleUpdateQty}
                onClear={handleClearCart}
                onPreview={handlePreviewFromCart}
              />
            ) : (
              <OrdersDrawer
                orders={orders}
                onRefresh={refreshState}
                onCancel={handleCancelOrder}
              />
            )}
          </div>
        </aside>
      </main>

      {showProfileModal && (
        <AuthModal
          currentUser={user}
          onSuccess={handleAuthSuccess}
          onClose={() => setShowProfileModal(false)}
        />
      )}
    </div>
  );
}
