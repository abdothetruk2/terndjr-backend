import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import api from '../services/api';
import { useTranslation } from 'react-i18next';
import { getProductView } from '../utils/product';
import { isGiftLine, lineKey } from '../utils/gift';

const CartContext = createContext(null);
const KEY = 'trendjr_cart';
const MAX_QTY = 10; // per line, when the product's stock isn't tracked

// A line's gift flag and its `key`: the product id, plus "|gift" when it is a gift (the
// same product as a gift and not as a gift is two lines). Lines saved before the flag
// existed are plain lines; wrapping and message saved by an older version are dropped.
function withKey(item) {
    // eslint-disable-next-line no-unused-vars
    const { giftWrap, giftMessage, ...line } = item;
    const isGift = isGiftLine(item);
    return { ...line, isGift, key: lineKey(item.id, { isGift }) };
}

function readCart() {
    try {
        const saved = JSON.parse(localStorage.getItem(KEY));
        if (!Array.isArray(saved)) return [];
        const lines = [];
        for (const item of saved.filter((entry) => entry && entry.id !== undefined).map(withKey)) {
            const same = lines.find((line) => line.key === item.key);
            if (same) same.quantity += Number(item.quantity) || 0;
            else lines.push(item);
        }
        return lines;
    } catch (err) {
        console.warn('Ignoring an unreadable saved cart:', err.message);
        return [];
    }
}

// Most a customer can put in one line. A tracked product's stock is shared by all of its
// lines (the same product as a gift and not as a gift).
function lineMax(item, list) {
    if (!item.tracked) return MAX_QTY;
    const others = list.reduce((sum, other) => (String(other.id) === String(item.id) && other.key !== item.key ? sum + other.quantity : sum), 0);
    return Math.max(0, (Number(item.stock) || 0) - others);
}

// What the cart keeps about a product (a display snapshot; the server re-prices
// everything when the order is placed, and refresh() updates it from the API)
function snapshot(product) {
    const view = getProductView(product);
    return {
        id: view.id,
        slug: view.slug,
        title: view.title,
        // every language of the name, so the cart follows a language switch
        name: product.name && typeof product.name === 'object' ? product.name : undefined,
        image: view.image,
        imageFallback: view.imageFallback,
        price: view.price,
        oldPrice: view.oldPrice,
        stock: view.stock,
        tracked: view.tracked,
    };
}

// Shopping cart kept in localStorage (survives reloads, synced across tabs)
export function CartProvider({ children }) {
    const [items, setItems] = useState(readCart);
    const { t } = useTranslation();
    const [toast, setToast] = useState(null); // { type: 'added' | 'error', title, text }
    const toastTimer = useRef(null);
    const itemsRef = useRef(items);

    useEffect(() => {
        itemsRef.current = items;
        localStorage.setItem(KEY, JSON.stringify(items));
    }, [items]);

    // Keep tabs in sync
    useEffect(() => {
        const onStorage = (e) => { if (e.key === KEY) setItems(readCart()); };
        window.addEventListener('storage', onStorage);
        return () => window.removeEventListener('storage', onStorage);
    }, []);

    useEffect(() => () => clearTimeout(toastTimer.current), []);

    const showToast = useCallback((next) => {
        clearTimeout(toastTimer.current);
        setToast(next);
        toastTimer.current = setTimeout(() => setToast(null), 2800);
    }, []);

    // isGift: the "This is a gift" switch (optional; without it a plain line).
    // Returns false (and says why) when the product can't be added.
    const addItem = useCallback((product, quantity = 1, isGift = false) => {
        const view = getProductView(product);
        if (!view.inStock) {
            showToast({ type: 'error', title: ['product.outOfStock'], text: view.title });
            return false;
        }
        const gift = isGift === true;
        const line = { ...snapshot(product), isGift: gift, key: lineKey(view.id, { isGift: gift }) };
        const existing = itemsRef.current.find((item) => item.key === line.key);
        if (lineMax(line, itemsRef.current) - (existing?.quantity || 0) <= 0) {
            showToast({ type: 'error', title: ['cart.maxReached', { count: line.tracked ? Math.max(0, Number(line.stock) || 0) : MAX_QTY }], text: view.title });
            return false;
        }
        setItems((list) => {
            const max = lineMax(line, list);
            const current = list.find((item) => item.key === line.key);
            if (current) {
                return list.map((item) => (item === current
                    ? { ...item, ...line, unavailable: false, priceChanged: false, quantity: Math.max(1, Math.min(max, item.quantity + quantity)) }
                    : item));
            }
            return [...list, { ...line, quantity: Math.max(1, Math.min(max, quantity)) }];
        });
        showToast({ type: 'added', title: [gift ? 'gift.addedToCart' : 'cart.added'], text: view.title });
        return true;
    }, [showToast]);

    // key: the line's `key` (for a plain line that is the product id)
    const setQuantity = useCallback((key, quantity) => {
        setItems((list) => list.map((item) => (item.key === String(key)
            ? { ...item, quantity: Math.max(1, Math.min(Math.max(1, lineMax(item, list)), quantity)) }
            : item)));
    }, []);

    // Turns a line's gift flag on or off. A line that then matches the other line of the
    // same product (the same flag) is merged into it.
    const updateGift = useCallback((key, isGift) => {
        const gift = isGift === true;
        setItems((list) => {
            const line = list.find((item) => item.key === String(key));
            if (!line) return list;
            const next = { ...line, isGift: gift, key: lineKey(line.id, { isGift: gift }) };
            if (next.key === line.key) return list;
            const target = list.find((item) => item.key === next.key);
            if (!target) return list.map((item) => (item === line ? next : item));
            const rest = list.filter((item) => item !== line);
            const merged = { ...target, quantity: target.quantity + line.quantity };
            merged.quantity = Math.max(1, Math.min(Math.max(1, lineMax(merged, rest)), merged.quantity));
            return rest.map((item) => (item === target ? merged : item));
        });
    }, []);

    const removeItem = useCallback((key) => setItems((list) => list.filter((item) => item.key !== String(key))), []);
    const clearCart = useCallback(() => setItems([]), []);

    // Re-reads current prices and stock from the API. Items that were hidden or
    // deleted get `unavailable`, sold-out ones `soldOut`, repriced ones `priceChanged`.
    const refresh = useCallback(async ({ signal } = {}) => {
        const current = itemsRef.current;
        const ids = current.map((item) => String(item.id)).filter((id) => /^\d+$/.test(id));
        if (ids.length === 0) return;
        const res = await api.get(`/api/products?ids=${ids.join(',')}`, { signal });
        const byId = new Map((Array.isArray(res.data) ? res.data : []).map((p) => [String(p.id), p]));
        setItems((list) => {
            const given = new Map(); // units of a tracked product given to its earlier lines
            return list.map((item) => {
                const product = byId.get(String(item.id));
                if (!product) return { ...item, unavailable: true };
                const fresh = snapshot(product);
                const stock = Math.max(0, Number(fresh.stock) || 0);
                const before = given.get(String(item.id)) || 0;
                const max = fresh.tracked ? stock - before : MAX_QTY;
                const quantity = max > 0 ? Math.min(item.quantity, max) : item.quantity;
                given.set(String(item.id), before + quantity);
                return {
                    ...item,
                    ...fresh,
                    quantity,
                    unavailable: false,
                    soldOut: fresh.tracked && stock <= 0,
                    priceChanged: item.priceChanged || Math.abs(Number(item.price) - fresh.price) > 0.004,
                };
            });
        });
    }, []);

    const buyable = items.filter((item) => !item.unavailable && !item.soldOut);
    const count = items.reduce((sum, item) => sum + item.quantity, 0);
    const subtotal = buyable.reduce((sum, item) => sum + item.price * item.quantity, 0);
    const maxFor = useCallback((item) => lineMax(item, items), [items]);

    return (
        <CartContext.Provider value={{ items, buyable, count, subtotal, addItem, setQuantity, updateGift, removeItem, clearCart, refresh, maxFor }}>
            {children}
            {toast && (
                <div className="fixed bottom-20 sm:bottom-6 end-4 start-4 sm:start-auto z-80 flex items-center gap-3 rounded-2xl bg-secondary px-4 py-3 text-sm text-white shadow-2xl sm:max-w-sm" role="status">
                    {toast.type === 'error'
                        ? <AlertCircle className="w-5 h-5 shrink-0 text-amber-400" aria-hidden="true" />
                        : <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-400" aria-hidden="true" />}
                    <span className="flex-1 min-w-0">
                        <span className="block font-bold">{t(...toast.title)}</span>
                        <span className="block truncate text-xs text-slate-300">{toast.text}</span>
                    </span>
                    {toast.type === 'added' && (
                        <Link to="/cart" onClick={() => setToast(null)} className="shrink-0 rounded-lg bg-white/10 px-3 py-1.5 text-xs font-bold hover:bg-white/20">{t('cart.viewCart')}</Link>
                    )}
                    <button type="button" onClick={() => setToast(null)} className="shrink-0 text-slate-400 hover:text-white" aria-label={t('common.close')}>
                        <X className="w-4 h-4" />
                    </button>
                </div>
            )}
        </CartContext.Provider>
    );
}

export function useCart() {
    const context = useContext(CartContext);
    if (!context) throw new Error('useCart must be used inside <CartProvider>');
    return context;
}
