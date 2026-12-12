import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import api, { getErrorMessage, setUnauthorizedHandler } from '../services/api';
import { clearToken, getToken, saveToken } from '../services/authToken';

const AuthContext = createContext(null);

// How this device signed in last time ('password' | 'google' | 'facebook'): the sign-in page
// marks that button "Last used"
const LAST_METHOD_KEY = 'trendjr_last_login';
function rememberMethod(method) {
    try { localStorage.setItem(LAST_METHOD_KEY, method); } catch { /* private mode */ }
}
export function lastSignInMethod() {
    try { return localStorage.getItem(LAST_METHOD_KEY); } catch { return null; }
}

// Logged-in user + login/register/logout (POST /api/auth/...). See API.md.
export function AuthProvider({ children }) {
    const [user, setUser] = useState(null);
    const [checking, setChecking] = useState(() => Boolean(getToken())); // validating a saved token

    // Any request that comes back 401 with our token: the session is over
    useEffect(() => {
        setUnauthorizedHandler(() => {
            clearToken();
            setUser(null);
        });
        return () => setUnauthorizedHandler(null);
    }, []);

    // A saved token may have expired (24 h: JWT_EXPIRES_IN): confirm it with GET /api/auth/me
    useEffect(() => {
        if (!getToken()) return undefined;
        const controller = new AbortController();
        api.get('/api/auth/me', { signal: controller.signal })
            .then((res) => setUser(res.data.user))
            .catch((err) => {
                if (controller.signal.aborted) return;
                // 401: expired/invalid token · 403: account blocked
                if (err.response?.status === 401 || err.response?.status === 403) clearToken();
                else console.warn('Could not restore the session:', getErrorMessage(err));
            })
            .finally(() => { if (!controller.signal.aborted) setChecking(false); });
        return () => controller.abort();
    }, []);

    const login = useCallback(async ({ username, password, remember }) => {
        const res = await api.post('/api/auth/login', { username, password });
        saveToken(res.data.token, remember);
        rememberMethod('password');
        setUser(res.data.user);
        return res.data.user;
    }, []);

    // "Sign in with Google": credential = the ID token from Google (GoogleSignInButton).
    // Google sign-ins are remembered on this device like "Remember me".
    const loginWithGoogle = useCallback(async (credential) => {
        const res = await api.post('/api/auth/google', { credential });
        saveToken(res.data.token, true);
        rememberMethod('google');
        setUser(res.data.user);
        return res.data;
    }, []);

    // "Continue with Facebook": accessToken from the Facebook JS SDK (FacebookLoginButton)
    const loginWithFacebook = useCallback(async (accessToken) => {
        const res = await api.post('/api/auth/facebook', { accessToken });
        saveToken(res.data.token, true);
        rememberMethod('facebook');
        setUser(res.data.user);
        return res.data;
    }, []);

    const register = useCallback(async ({ username, email, password, phone }) => {
        const res = await api.post('/api/auth/register', { username, email, password, phone: phone || undefined });
        saveToken(res.data.token, true);
        rememberMethod('password');
        setUser(res.data.user);
        return res.data.user;
    }, []);

    const logout = useCallback(async () => {
        try {
            await api.post('/api/auth/logout');
        } catch (err) {
            // The token is removed below anyway, so the user is signed out on this device
            console.warn('Logout request failed:', getErrorMessage(err));
        }
        clearToken();
        setUser(null);
    }, []);

    // After the user edits their own details (PATCH /api/auth/me)
    const updateUser = useCallback((nextUser) => setUser(nextUser), []);

    return (
        <AuthContext.Provider value={{ user, checking, login, loginWithGoogle, loginWithFacebook, register, logout, updateUser }}>
            {children}
        </AuthContext.Provider>
    );
}

export function useAuth() {
    const context = useContext(AuthContext);
    if (!context) throw new Error('useAuth must be used inside <AuthProvider>');
    return context;
}
