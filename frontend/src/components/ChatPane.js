import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  ExternalLink,
  History,
  MapPin,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Star,
  X,
} from 'lucide-react';
import { api } from '../api';

const SUGGESTIONS = [
  { text: 'Spicy veg under ₹300 in 30 mins, no peanuts', cls: 'bg-orange-50 border-orange-200 text-orange-700 hover:bg-orange-100' },
  { text: 'Order 10 paneer biryanis for the office', cls: 'bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100' },
  { text: 'Something nice', cls: 'bg-violet-50 border-violet-200 text-violet-700 hover:bg-violet-100' },
  { text: 'Order from Dosa Junction 7', cls: 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100' },
];

// Official example prompts from https://github.com/Zomato/mcp-server-manifest
const ZOMATO_SUGGESTIONS = [
  { text: 'Show me the best rated restaurants near me', cls: 'bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100' },
  { text: 'Find pizza places within 3km', cls: 'bg-orange-50 border-orange-200 text-orange-700 hover:bg-orange-100' },
  { text: 'Show me vegan restaurants in my area', cls: 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100' },
  { text: 'Add 2 margherita pizzas from dominoz to my cart', cls: 'bg-amber-50 border-amber-200 text-amber-800 hover:bg-amber-100' },
  { text: 'Order my usual coffee', cls: 'bg-violet-50 border-violet-200 text-violet-700 hover:bg-violet-100' },
  { text: 'Reorder from my last order', cls: 'bg-indigo-50 border-indigo-200 text-indigo-700 hover:bg-indigo-100' },
  { text: 'Order butter chicken with naan from a nearby restaurant', cls: 'bg-pink-50 border-pink-200 text-pink-700 hover:bg-pink-100' },
];

function extractZomatoPaymentInfo(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const flat = JSON.stringify(payload);
  const root = payload.result || payload.data || payload;
  const qrSrc =
    root.qr_code_url ||
    root.qr_url ||
    root.qr_image ||
    root.qr_code ||
    (flat.match(/https?:\/\/[^"'\s]+(?:qr|payment)[^"'\s]*/i) || [])[0] ||
    (flat.match(/data:image\/[^"'\s]+/i) || [])[0] ||
    '';
  const payLink =
    root.payment_url ||
    root.payment_link ||
    root.upi_link ||
    root.upi_url ||
    root.deep_link ||
    (flat.match(/upi:\/\/[^"'\s]+/i) || [])[0] ||
    '';
  if (!qrSrc && !payLink) return null;
  return { qrSrc, payLink, amount: root.total || root.amount || root.to_pay || null };
}

const PROVIDERS = [
  { id: 'twiggy', label: 'Twiggy', note: 'Built-in catalog' },
  { id: 'zomato', label: 'Zomato', note: 'Sign in with your Zomato account to order live' },
];

function formatInlineMarkdown(text) {
  const parts = String(text || '').split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={idx} className="font-semibold text-[#0F172A]">{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={idx} className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 font-mono text-[11px]">
          {part.slice(1, -1)}
        </code>
      );
    }
    return part;
  });
}

function parseOptionLine(rawLine) {
  const line = rawLine.replace(/^\s*[-*•]\s+/, '').trim();
  if (!line) return null;

  // Match "**Restaurant** — details" or "**Restaurant** - details"
  const boldMatch = line.match(/^\*\*([^*]+)\*\*\s*(?:[—–-]\s*)(.+)$/);
  const title = boldMatch ? boldMatch[1].trim() : line.replace(/\*\*/g, '').trim();
  const rest = boldMatch ? boldMatch[2].trim() : '';

  if (!rest) {
    return { title, dish: '', price: '', rating: '', eta: '', distance: '', raw: line };
  }

  const segments = rest.split(/\s*·\s*/).map((s) => s.trim()).filter(Boolean);
  let dish = '';
  let price = '';
  let rating = '';
  let eta = '';
  let distance = '';
  const extras = [];

  for (const seg of segments) {
    if (!price) {
      const pm = seg.match(/₹\s*\d+(?:\.\d+)?/);
      if (pm) {
        price = pm[0].replace(/\s+/g, '');
        const cleaned = seg.replace(pm[0], '').replace(/[()]/g, (m) => m).trim().replace(/[-–—,\s]+$/, '');
        if (cleaned && !dish) {
          dish = cleaned;
        }
        continue;
      }
    }
    if (!rating && /\d(?:\.\d)?\s*★|★\s*\d(?:\.\d)?/.test(seg)) {
      const rm = seg.match(/\d(?:\.\d)?/);
      rating = rm ? rm[0] : seg.replace('★', '').trim();
      continue;
    }
    if (!eta && /\bmin(s|utes?)?\b/i.test(seg)) {
      eta = seg.replace(/^~\s*/, '');
      continue;
    }
    if (!distance && /\bkm\b/i.test(seg)) {
      distance = seg;
      continue;
    }
    if (!dish) {
      dish = seg;
    } else {
      extras.push(seg);
    }
  }

  if (extras.length > 0) {
    dish = dish ? `${dish} · ${extras.join(' · ')}` : extras.join(' · ');
  }

  return { title, dish, price, rating, eta, distance, raw: line };
}

function splitAssistantContent(content) {
  const lines = String(content || '').split('\n');
  const blocks = [];
  let textBuf = [];
  let listBuf = [];

  function flushText() {
    const joined = textBuf.join('\n').trim();
    if (joined) blocks.push({ type: 'text', value: joined });
    textBuf = [];
  }

  function flushList() {
    if (listBuf.length > 0) {
      blocks.push({ type: 'options', items: listBuf.map(parseOptionLine).filter(Boolean) });
      listBuf = [];
    }
  }

  for (const line of lines) {
    if (/^\s*[-*•]\s+/.test(line)) {
      flushText();
      listBuf.push(line);
    } else {
      flushList();
      textBuf.push(line);
    }
  }
  flushText();
  flushList();
  return blocks;
}

function FormattedAssistantMessage({ content, onPickOption, disabled }) {
  const blocks = splitAssistantContent(content);
  const hasOptions = blocks.some((b) => b.type === 'options' && b.items.length > 0);

  if (!hasOptions) {
    return (
      <div className="max-w-[85%] rounded-2xl rounded-bl-sm px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap bg-white border border-orange-100 text-[#0F172A] shadow-sm">
        {formatInlineMarkdown(content)}
      </div>
    );
  }

  return (
    <div className="max-w-[95%] w-full space-y-2">
      {blocks.map((block, bIdx) => {
        if (block.type === 'text') {
          return (
            <div
              key={bIdx}
              className="rounded-2xl rounded-bl-sm px-3.5 py-2 text-[13px] leading-relaxed bg-white border border-orange-100 text-[#0F172A] shadow-sm w-fit max-w-full"
            >
              {formatInlineMarkdown(block.value)}
            </div>
          );
        }

        return (
          <div key={bIdx} className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {block.items.map((item, iIdx) => {
              const orderPrompt = item.dish
                ? `Order ${item.dish} from ${item.title}`
                : `Show menu for ${item.title}`;
              return (
                <button
                  key={iIdx}
                  type="button"
                  disabled={disabled}
                  onClick={() => onPickOption && onPickOption(orderPrompt)}
                  className="text-left p-3 rounded-xl bg-white border border-orange-200/80 hover:border-orange-400 hover:shadow-md transition flex flex-col justify-between gap-2 group disabled:opacity-60"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[13px] font-bold text-[#0F172A] group-hover:text-orange-600 truncate transition">
                        {item.title}
                      </div>
                      {item.dish && (
                        <div className="text-[11.5px] text-slate-600 mt-0.5 line-clamp-2">
                          {item.dish}
                        </div>
                      )}
                    </div>
                    {item.price && (
                      <span className="shrink-0 px-2 py-0.5 rounded-full bg-gradient-to-r from-[#F97316] to-[#EC4899] text-white text-[11px] font-bold shadow-sm">
                        {item.price}
                      </span>
                    )}
                  </div>

                  {(item.rating || item.eta || item.distance) && (
                    <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] font-medium">
                      {item.rating && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                          <Star className="w-2.5 h-2.5 fill-emerald-500 text-emerald-500" />
                          {item.rating}
                        </span>
                      )}
                      {item.eta && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-200">
                          <Clock className="w-2.5 h-2.5" />
                          {item.eta}
                        </span>
                      )}
                      {item.distance && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-violet-50 text-violet-700 border border-violet-200">
                          <MapPin className="w-2.5 h-2.5" />
                          {item.distance}
                        </span>
                      )}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

export default function ChatPane({
  messages,
  streamingText,
  liveToolStatus,
  pendingPreview,
  latestDelivered,
  mcpProvider = 'twiggy',
  onChangeProvider,
  loading,
  onSend,
  onConfirmPreview,
  onCancelPreview,
  onNewChat,
}) {
  const [input, setInput] = useState('');
  const [hvAck, setHvAck] = useState(false);
  const [oauthMsg, setOauthMsg] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [copiedLoginUrl, setCopiedLoginUrl] = useState(false);
  const [connectedMap, setConnectedMap] = useState({ zomato: false });
  const [authUrlMap, setAuthUrlMap] = useState({ zomato: '' });
  const bottomRef = useRef(null);
  const isDeployedHost =
    typeof window !== 'undefined' &&
    !['127.0.0.1', 'localhost'].includes(window.location.hostname);

  useEffect(() => {
    setOauthMsg('');
    setConnecting(false);
    setCopiedLoginUrl(false);
    if (mcpProvider !== 'zomato') return undefined;

    let cancelled = false;
    api
      .getProviderStatus(mcpProvider)
      .then((s) => {
        if (cancelled) return;
        const isConn = Boolean(s.connected);
        setConnectedMap((prev) => ({ ...prev, [mcpProvider]: isConn }));
        if (!isConn) {
          api
            .startProviderOAuth(mcpProvider)
            .then((data) => {
              if (!cancelled && data?.authorize_url) {
                setAuthUrlMap((prev) => ({ ...prev, [mcpProvider]: data.authorize_url }));
              }
            })
            .catch(() => {});
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [mcpProvider]);

  useEffect(() => {
    function markConnected(prov) {
      setConnecting(false);
      setConnectedMap((prev) => ({ ...prev, [prov]: true }));
      setAuthUrlMap((prev) => ({ ...prev, [prov]: '' }));
      setOauthMsg(`${prov.charAt(0).toUpperCase() + prov.slice(1)} connected.`);
    }
    function onMsg(ev) {
      if (ev.data && ev.data.type === 'provider_connected' && ev.data.connected) {
        markConnected(ev.data.provider);
      }
    }
    window.addEventListener('message', onMsg);
    let bc = null;
    if (typeof BroadcastChannel !== 'undefined') {
      bc = new BroadcastChannel('twiggy_oauth');
      bc.onmessage = (ev) => {
        if (ev.data && ev.data.type === 'provider_connected' && ev.data.connected) {
          markConnected(ev.data.provider);
        }
      };
    }
    return () => {
      window.removeEventListener('message', onMsg);
      if (bc) bc.close();
    };
  }, []);

  useEffect(() => {
    if (!connecting || mcpProvider !== 'zomato') return undefined;
    const poll = setInterval(() => {
      api
        .getProviderStatus(mcpProvider)
        .then((s) => {
          if (s.connected) {
            setConnectedMap((prev) => ({ ...prev, [mcpProvider]: true }));
            setAuthUrlMap((prev) => ({ ...prev, [mcpProvider]: '' }));
            setConnecting(false);
            setOauthMsg(`${mcpProvider.charAt(0).toUpperCase() + mcpProvider.slice(1)} connected.`);
          }
        })
        .catch(() => {});
    }, 2000);
    const timeout = setTimeout(() => {
      setConnecting(false);
      setOauthMsg('Sign-in check timed out. Click Connect or Copy Login URL to try again.');
    }, 180000);
    return () => {
      clearInterval(poll);
      clearTimeout(timeout);
    };
  }, [connecting, mcpProvider]);

  async function ensureAuthUrl(provider) {
    if (authUrlMap[provider]) return authUrlMap[provider];
    const data = await api.startProviderOAuth(provider);
    if (data?.authorize_url) {
      setAuthUrlMap((prev) => ({ ...prev, [provider]: data.authorize_url }));
      return data.authorize_url;
    }
    return '';
  }

  async function handleConnectProvider() {
    setOauthMsg('');
    setConnecting(true);
    try {
      const url = await ensureAuthUrl(mcpProvider);
      if (url) {
        window.location.assign(url);
      } else {
        setConnecting(false);
      }
    } catch (err) {
      setConnecting(false);
      setOauthMsg(err.message);
    }
  }

  async function handleOpenExternalBrowser() {
    setOauthMsg('');
    setConnecting(true);
    try {
      const url = await ensureAuthUrl(mcpProvider);
      if (url) {
        window.open(url, '_blank', 'noopener,noreferrer');
      } else {
        setConnecting(false);
      }
    } catch (err) {
      setConnecting(false);
      setOauthMsg(err.message);
    }
  }

  async function handleCopyLoginUrl() {
    setOauthMsg('');
    try {
      const url = await ensureAuthUrl(mcpProvider);
      if (!url) return;
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      }
      setCopiedLoginUrl(true);
      setConnecting(true);
      setTimeout(() => setCopiedLoginUrl(false), 2500);
    } catch (err) {
      setOauthMsg(err.message);
    }
  }

  async function handleDisconnectProvider() {
    await api.disconnectProvider(mcpProvider).catch(() => {});
    setConnectedMap((prev) => ({ ...prev, [mcpProvider]: false }));
    setAuthUrlMap((prev) => ({ ...prev, [mcpProvider]: '' }));
    setConnecting(false);
    setOauthMsg('');
  }

  useEffect(() => {
    setHvAck(false);
  }, [pendingPreview?.confirmation_id]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingText, liveToolStatus, pendingPreview]);

  function handleSubmit(e) {
    e.preventDefault();
    if (!input.trim() || loading) return;
    onSend(input.trim());
    setInput('');
  }

  return (
    <div className="bg-white/95 backdrop-blur border border-orange-200/80 rounded-2xl shadow-md flex flex-col h-full overflow-hidden">
      <div className="px-4 py-2.5 border-b border-orange-100 flex flex-wrap items-center justify-between gap-2 bg-gradient-to-r from-[#FFF7ED] via-[#FFF1F2] to-[#EEF2FF] shrink-0">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-orange-500" />
          <h2 className="text-sm font-bold text-[#0F172A]">Genie Assistant</h2>
          <div className="ml-1 flex items-center bg-white/80 p-0.5 rounded-xl border border-orange-200/70 shadow-sm">
            {PROVIDERS.map((p) => (
              <button
                key={p.id}
                type="button"
                title={p.note}
                onClick={() => onChangeProvider && onChangeProvider(p.id)}
                className={`px-2.5 py-0.5 rounded-lg text-[11px] font-semibold transition ${
                  mcpProvider === p.id
                    ? p.id === 'zomato'
                      ? 'bg-gradient-to-r from-rose-500 to-red-500 text-white shadow-sm'
                      : 'bg-gradient-to-r from-[#F97316] to-[#EC4899] text-white shadow-sm'
                    : 'text-slate-600 hover:text-orange-600'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {latestDelivered && mcpProvider === 'twiggy' && (
            <button
              type="button"
              disabled={loading}
              onClick={() => onSend('Order my usual')}
              className="text-[11px] px-2.5 py-1 rounded-full bg-indigo-100 hover:bg-indigo-200 text-indigo-700 font-semibold flex items-center gap-1.5 transition truncate max-w-[180px]"
            >
              <History className="w-3 h-3 shrink-0" />
              <span className="truncate">Reorder {latestDelivered.restaurant_name}</span>
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={onNewChat}
            title="Clear chat & cart"
            className="text-[11px] px-2.5 py-1 rounded-full border border-orange-200 bg-white hover:bg-orange-50 text-slate-600 font-medium flex items-center gap-1 transition"
          >
            <RotateCcw className="w-3 h-3 text-orange-500" />
            <span>New Chat</span>
          </button>
        </div>
      </div>

      {mcpProvider !== 'twiggy' && (
        <div className="px-4 py-2 border-b border-rose-100 bg-gradient-to-r from-rose-50/70 to-orange-50/50 space-y-1.5 text-[11px] shrink-0">
          {isDeployedHost && !connectedMap[mcpProvider] ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5 max-w-[75%]">
                <div className="font-semibold text-amber-800">
                  Zomato OAuth is restricted to approved apps &amp; local development
                </div>
                <p className="text-[10.5px] text-slate-600">
                  Zomato blocks public redirect URLs like <code className="px-1 rounded bg-white/80">{window.location.origin}/callback</code>. Run Twiggy Genie locally for live Zomato OAuth, or switch to <strong>Twiggy</strong> to test ordering live here.
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onChangeProvider && onChangeProvider('twiggy')}
                  className="px-3 py-1 rounded-lg bg-gradient-to-r from-[#F97316] to-[#EC4899] text-white text-[11px] font-semibold shadow-sm"
                >
                  Use Twiggy
                </button>
                <a
                  href="https://github.com/Zomato/mcp-server-manifest"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-2.5 py-1 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-[#0F172A] text-[11px] font-medium inline-flex items-center gap-1"
                >
                  <ExternalLink className="w-3 h-3 text-rose-500" />
                  <span>Docs</span>
                </a>
              </div>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-col">
                  <span className="font-medium text-[#0F172A]">
                    {PROVIDERS.find((p) => p.id === mcpProvider)?.note}
                  </span>
                  {oauthMsg && <span className="text-[10px] text-slate-600">{oauthMsg}</span>}
                </div>
                {connectedMap[mcpProvider] ? (
                  <div className="flex items-center gap-2">
                    <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700 border border-emerald-200 font-semibold">
                      Connected ✓
                    </span>
                    <button
                      type="button"
                      onClick={handleDisconnectProvider}
                      className="px-2.5 py-1 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-600 font-medium transition"
                    >
                      Disconnect
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleConnectProvider}
                      className="px-3 py-1 rounded-lg bg-gradient-to-r from-rose-500 to-red-500 hover:opacity-95 text-white text-[11px] font-semibold shadow-sm transition"
                    >
                      {connecting
                        ? `Waiting for ${PROVIDERS.find((p) => p.id === mcpProvider)?.label}...`
                        : `Connect ${PROVIDERS.find((p) => p.id === mcpProvider)?.label}`}
                    </button>
                    <button
                      type="button"
                      onClick={handleOpenExternalBrowser}
                      title="Open sign-in in a new browser tab or Chrome/Edge"
                      className="px-2.5 py-1 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-[#0F172A] text-[11px] font-medium inline-flex items-center gap-1 transition"
                    >
                      <ExternalLink className="w-3 h-3 text-rose-500" />
                      <span>Open in External Browser</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCopyLoginUrl}
                      title="Copy login URL to open in Chrome/Edge"
                      className="px-2.5 py-1 rounded-lg border border-orange-200 bg-white hover:bg-orange-50 text-slate-700 text-[11px] font-medium inline-flex items-center gap-1 transition"
                    >
                      {copiedLoginUrl ? (
                        <Check className="w-3 h-3 text-emerald-600" />
                      ) : (
                        <Copy className="w-3 h-3 text-orange-500" />
                      )}
                      <span>{copiedLoginUrl ? 'Copied' : 'Copy Login URL'}</span>
                    </button>
                    {connecting && (
                      <button
                        type="button"
                        onClick={() => setConnecting(false)}
                        className="px-2 py-1 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-600 text-[11px] font-medium transition"
                      >
                        Stop
                      </button>
                    )}
                  </div>
                )}
              </div>
              {!connectedMap[mcpProvider] ? (
                <p className="text-[10px] text-slate-600">
                  Using an embedded IDE browser? Open sign-in in Chrome/Edge to complete the redirect
                  {connecting ? ' — checking connection every 2s…' : '.'}
                </p>
              ) : (
                <p className="text-[10px] text-slate-500">
                  Zomato MCP is for testing purposes only — supports discovery, menus, cart, tracking &amp; QR code payment.
                </p>
              )}
            </>
          )}
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-4 space-y-3.5 bg-gradient-to-b from-orange-50/30 via-white to-indigo-50/20">
        {messages.map((m, idx) => {
          const isLastTurn = idx === messages.length - 1;
          const hideDuplicateSummary = m.role === 'assistant' && m.hasPreview && pendingPreview && isLastTurn;
          if (hideDuplicateSummary) return null;

          return (
            <div
              key={idx}
              className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              {m.role === 'user' ? (
                <div className="max-w-[85%] rounded-2xl rounded-br-sm px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap bg-gradient-to-r from-[#F97316] to-[#EC4899] text-white shadow-sm">
                  {m.content}
                </div>
              ) : (
                <>
                  <FormattedAssistantMessage
                    content={m.content}
                    disabled={loading}
                    onPickOption={(promptText) => onSend(promptText)}
                  />
                  {m.zomatoCart && (
                    <div className="mt-2 max-w-[90%] p-3 rounded-xl border border-rose-200 bg-gradient-to-r from-rose-50 to-orange-50 text-xs space-y-1.5 shadow-sm">
                      <div className="font-bold text-rose-700 flex items-center justify-between gap-2">
                        <span>Zomato Live Cart</span>
                        {(m.zomatoCart.cart_id || m.zomatoCart.result?.cart_id) && (
                          <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-white border border-rose-200 text-rose-600">
                            {m.zomatoCart.cart_id || m.zomatoCart.result?.cart_id}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={loading}
                        onClick={() => onSend('yes, checkout my Zomato cart')}
                        className="mt-1 px-3 py-1.5 rounded-lg bg-gradient-to-r from-rose-500 to-red-500 hover:opacity-95 text-white text-[11px] font-semibold shadow-sm"
                      >
                        Confirm &amp; Generate QR Payment
                      </button>
                    </div>
                  )}
                  {(() => {
                    const pay = extractZomatoPaymentInfo(m.zomatoPayment);
                    if (!pay) return null;
                    return (
                      <div className="mt-2 max-w-[90%] p-3.5 rounded-xl border border-emerald-200 bg-gradient-to-br from-emerald-50 to-teal-50 text-xs space-y-2 shadow-sm">
                        <div className="font-bold text-emerald-800 flex items-center justify-between">
                          <span>Zomato QR Code Payment</span>
                          {pay.amount && <span className="text-emerald-700">₹{pay.amount}</span>}
                        </div>
                        {pay.qrSrc && (
                          <img
                            src={pay.qrSrc}
                            alt="Zomato UPI QR Code"
                            className="w-40 h-40 rounded-lg border border-emerald-200 bg-white p-1"
                          />
                        )}
                        {pay.payLink && (
                          <a
                            href={pay.payLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold"
                          >
                            <ExternalLink className="w-3 h-3" />
                            Pay via UPI / Link
                          </a>
                        )}
                      </div>
                    );
                  })()}
                </>
              )}
            </div>
          );
        })}

        {streamingText && (
          <div className="flex flex-col items-start">
            <div className="max-w-[85%] rounded-2xl rounded-bl-sm px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap bg-white border border-orange-100 text-[#0F172A] shadow-sm">
              {formatInlineMarkdown(streamingText)}
              <span className="inline-block w-1.5 h-4 ml-1 align-middle bg-orange-500 animate-pulse" />
            </div>
          </div>
        )}

        {liveToolStatus && !streamingText && (
          <div className="text-xs font-medium text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-full px-3 py-1.5 w-fit animate-pulse">
            {liveToolStatus}
          </div>
        )}

        {pendingPreview && (
          <div className="p-3.5 rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 to-teal-50 shadow-sm space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-emerald-800 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                Order Summary · {pendingPreview.restaurant_name}
              </span>
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-white text-sky-700 border border-sky-200">
                ~{pendingPreview.eta_mins} mins
              </span>
            </div>

            <div className="text-xs text-[#0F172A] space-y-1">
              {pendingPreview.items.map((it) => (
                <div key={it.id} className="flex justify-between">
                  <span>{it.quantity}× {it.dish_name}</span>
                  <span className="font-medium">₹{it.line_total}</span>
                </div>
              ))}
              <div className="pt-1.5 border-t border-emerald-200 flex justify-between font-bold text-sm text-emerald-900">
                <span>Total</span>
                <span>₹{pendingPreview.total_amount}</span>
              </div>
              <div className="text-[11px] text-slate-600">
                Delivering to {pendingPreview.delivery_address}
              </div>
            </div>

            {pendingPreview.requires_high_value_confirm && (
              <label className="flex items-start gap-2 p-2 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-900 cursor-pointer">
                <input
                  type="checkbox"
                  checked={hvAck}
                  onChange={(e) => setHvAck(e.target.checked)}
                  className="mt-0.5 accent-amber-600"
                />
                <span>
                  <AlertTriangle className="w-3.5 h-3.5 inline mr-1 text-amber-600" />
                  Order is over ₹{pendingPreview.high_value_threshold}. Confirm high-value order.
                </span>
              </label>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={loading || (pendingPreview.requires_high_value_confirm && !hvAck)}
                onClick={() => onConfirmPreview(pendingPreview.confirmation_id, hvAck)}
                className="flex-1 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:opacity-95 disabled:opacity-40 text-white text-xs font-bold shadow-sm transition"
              >
                Confirm & Place Order (₹{pendingPreview.total_amount})
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={onCancelPreview}
                className="px-3 py-2 rounded-xl border border-emerald-200 bg-white hover:bg-rose-50 hover:text-rose-600 text-xs font-medium text-slate-600 flex items-center gap-1 transition"
              >
                <X className="w-3.5 h-3.5" />
                Cancel
              </button>
            </div>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Colorful Suggestion Pills */}
      <div className="px-3 py-2 border-t border-orange-100 bg-gradient-to-r from-[#FFF7ED] via-[#FFF1F2] to-[#EEF2FF] flex flex-wrap gap-1.5 shrink-0">
        {(mcpProvider === 'zomato' ? ZOMATO_SUGGESTIONS : SUGGESTIONS).map((s, idx) => (
          <button
            key={idx}
            type="button"
            disabled={loading}
            onClick={() => onSend(s.text)}
            className={`text-[11px] font-medium px-2.5 py-1 rounded-full border whitespace-nowrap shrink-0 transition ${s.cls}`}
          >
            {s.text}
          </button>
        ))}
      </div>

      <form onSubmit={handleSubmit} className="p-3 border-t border-orange-100 flex gap-2 bg-white shrink-0">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="What would you like to eat today?"
          className="flex-1 px-3.5 py-2 rounded-xl border border-orange-200 bg-orange-50/30 text-sm text-[#0F172A] placeholder-slate-500 focus:outline-none focus:border-orange-400 focus:ring-2 focus:ring-orange-100"
        />
        <button
          type="submit"
          disabled={loading || !input.trim()}
          className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#F97316] to-[#EC4899] hover:opacity-95 disabled:opacity-40 text-white text-sm font-bold flex items-center gap-1.5 shadow-sm transition"
        >
          <Send className="w-4 h-4" />
          Send
        </button>
      </form>
    </div>
  );
}
