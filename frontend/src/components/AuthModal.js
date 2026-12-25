import React, { useState } from 'react';
import { LocateFixed, ShieldCheck, Sparkles, X } from 'lucide-react';
import { api, setToken } from '../api';
import { fetchLiveLocation } from '../utils/geolocation';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];

export default function AuthModal({ currentUser, onSuccess, onClose }) {
  const isProfileEdit = Boolean(currentUser);
  const [tab, setTab] = useState(isProfileEdit ? 'profile' : 'login');

  const [name, setName] = useState(currentUser?.name || '');
  const [email, setEmail] = useState(currentUser?.email || 'aarav@twiggy.ai');
  const [password, setPassword] = useState('password123');
  const [address, setAddress] = useState(currentUser?.address || '12th Main, Indiranagar, Bengaluru');
  const [city, setCity] = useState(currentUser?.city || 'Bengaluru');
  const [diet, setDiet] = useState(currentUser?.diet || 'veg');
  const [allergensText, setAllergensText] = useState((currentUser?.allergens || []).join(', '));
  const [budget, setBudget] = useState(String(currentUser?.default_budget || 500));

  const [loading, setLoading] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState('');

  async function handleUseLiveLocation() {
    setError('');
    setLocating(true);
    try {
      const loc = await fetchLiveLocation();
      setAddress(loc.fullAddress);
      if (loc.matchedCity) {
        setCity(loc.matchedCity);
      }
    } catch (err) {
      setError(err.message || 'Unable to retrieve live location');
    } finally {
      setLocating(false);
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    const allergens = allergensText
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

    try {
      if (isProfileEdit) {
        const updated = await api.updateProfile({
          name,
          address,
          city,
          diet,
          allergens,
          default_budget: Number(budget) || 500,
        });
        onSuccess(updated);
      } else if (tab === 'login') {
        const data = await api.login(email, password);
        setToken(data.token);
        onSuccess(data.user);
      } else {
        const data = await api.signup({
          name: name || email.split('@')[0],
          email,
          password,
          address,
          city,
          diet,
          allergens,
          default_budget: Number(budget) || 500,
        });
        setToken(data.token);
        onSuccess(data.user);
      }
    } catch (err) {
      setError(err.message || 'Authentication error');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[3px] flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-white border border-orange-200 rounded-2xl shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-orange-100 flex items-center justify-between bg-gradient-to-r from-[#FFF7ED] via-[#FFF1F2] to-[#EEF2FF]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-[#F97316] via-[#EC4899] to-[#8B5CF6] flex items-center justify-center text-white shadow-sm">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-[#0F172A]">
                {isProfileEdit ? 'Dietary & Delivery Profile' : 'Sign in to Twiggy Genie'}
              </h2>
              <p className="text-[11px] text-[#475569]">
                Your food. Your preferences. Your AI assistant.
              </p>
            </div>
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-white/70 text-[#475569]"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="p-6 space-y-4 max-h-[82vh] overflow-y-auto">
          {!isProfileEdit && (
            <div className="flex bg-gradient-to-r from-orange-50 to-rose-50 border border-orange-100 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => setTab('login')}
                className={`flex-1 py-1.5 text-xs font-semibold rounded-lg transition ${
                  tab === 'login'
                    ? 'bg-gradient-to-r from-[#F97316] to-[#EC4899] text-white shadow-sm'
                    : 'text-slate-600'
                }`}
              >
                Login
              </button>
              <button
                type="button"
                onClick={() => setTab('signup')}
                className={`flex-1 py-1.5 text-xs font-semibold rounded-lg transition ${
                  tab === 'signup'
                    ? 'bg-gradient-to-r from-[#F97316] to-[#EC4899] text-white shadow-sm'
                    : 'text-slate-600'
                }`}
              >
                Sign Up
              </button>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3">
            {(isProfileEdit || tab === 'signup') && (
              <div>
                <label className="block text-xs font-medium text-[#424242] mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Priya Nair"
                  className="w-full px-3 py-2 rounded-lg border border-[#D1D1D1] text-sm focus:outline-none focus:border-[#0F6CBD]"
                />
              </div>
            )}

            {!isProfileEdit && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#424242] mb-1">Email</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-[#D1D1D1] text-sm focus:outline-none focus:border-[#0F6CBD]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#424242] mb-1">Password</label>
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-[#D1D1D1] text-sm focus:outline-none focus:border-[#0F6CBD]"
                  />
                </div>
              </div>
            )}

            {(isProfileEdit || tab === 'signup') && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-[#424242] mb-1">City</label>
                    <select
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-[#D1D1D1] text-sm bg-white focus:outline-none focus:border-[#0F6CBD]"
                    >
                      {CITIES.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#424242] mb-1">Diet</label>
                    <select
                      value={diet}
                      onChange={(e) => setDiet(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-[#D1D1D1] text-sm bg-white focus:outline-none focus:border-[#0F6CBD]"
                    >
                      <option value="veg">Veg</option>
                      <option value="jain">Jain</option>
                      <option value="eggetarian">Eggetarian</option>
                      <option value="nonveg">Non-Veg</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-[#424242] mb-1">
                      Allergens (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={allergensText}
                      onChange={(e) => setAllergensText(e.target.value)}
                      placeholder="peanut, shellfish, dairy"
                      className="w-full px-3 py-2 rounded-lg border border-[#D1D1D1] text-sm focus:outline-none focus:border-[#0F6CBD]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#424242] mb-1">
                      Default Budget (₹)
                    </label>
                    <input
                      type="number"
                      min="50"
                      value={budget}
                      onChange={(e) => setBudget(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-[#D1D1D1] text-sm focus:outline-none focus:border-[#0F6CBD]"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-medium text-[#424242]">
                      Delivery Address
                    </label>
                    <button
                      type="button"
                      disabled={locating}
                      onClick={handleUseLiveLocation}
                      className="text-[11px] font-medium text-[#0F6CBD] hover:text-[#115EA3] disabled:opacity-50 inline-flex items-center gap-1"
                    >
                      <LocateFixed className="w-3 h-3" />
                      {locating ? 'Locating...' : 'Use Live Location'}
                    </button>
                  </div>
                  <input
                    type="text"
                    required
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-[#D1D1D1] text-sm focus:outline-none focus:border-[#0F6CBD]"
                  />
                </div>
              </>
            )}

            {error && (
              <div className="text-xs text-[#C50F1F] bg-[#FDF3F4] border border-[#F1BBBC] rounded-lg px-3 py-2">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 rounded-xl bg-gradient-to-r from-[#F97316] via-[#EC4899] to-[#8B5CF6] hover:opacity-95 text-white text-sm font-semibold flex items-center justify-center gap-2 shadow-md transition"
            >
              <ShieldCheck className="w-4 h-4" />
              {loading
                ? 'Saving...'
                : isProfileEdit
                ? 'Save Profile'
                : tab === 'login'
                ? 'Sign In'
                : 'Create Account'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
