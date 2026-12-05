"use client"

import { createContext, useContext, useState, useEffect, useRef } from 'react';
import { User } from '@/components/types';
import { useCookies } from 'react-cookie';
import { jwtDecode } from 'jwt-decode';
import { usePathname, useRouter } from 'next/navigation';

type AuthContextType = {
    user: User | null
    logout: () => void
}

const AuthContext = createContext<AuthContextType>({ user: null, logout: () => { } });

// the pages that work without a session
const OPEN = ["/login", "/initialize"];

/** The sign-in cookie: the whole site, sent to this site only, and Secure over https only (a browser drops a Secure
 *  cookie on plain http, which would undo the sign-in at once). */
export const sessionCookie = () => ({
    path: "/",
    sameSite: "strict" as const,
    secure: typeof window !== "undefined" && window.location.protocol === "https:",
    expires: new Date(Date.now() + 60 * 60 * 1000),
});

// A session that ended without the user signing out (it expired, or the NMS no longer accepts it): the login page says
// so, once.
const ENDED = "tossi-session-ended";
const markEnded = () => {
    try {
        sessionStorage.setItem(ENDED, "1");
    } catch {
        // no storage: the login page only asks to sign in
    }
};
export function takeSessionEnded(): boolean {
    try {
        const ended = sessionStorage.getItem(ENDED) === "1";
        sessionStorage.removeItem(ENDED);
        return ended;
    } catch {
        return false;
    }
}

export const AuthProvider = ({ children }: Readonly<{ children: React.ReactNode }>) => {
    const [cookies, , removeCookie] = useCookies(['user_token']);
    const [user, setUser] = useState<User | null>(null);
    const router = useRouter();
    const pathname = usePathname();
    const had = useRef(false);       // a session was open in this tab
    const leaving = useRef(false);   // the user signed out

    const token = cookies.user_token;
    useEffect(() => {
        let u: User | null = null;
        if (token) {
            try {
                u = { ...(jwtDecode(token) as User), authToken: token };
            } catch {
                u = null;            // not a token this NMS made: drop it instead of breaking every page
            }
            if (u?.exp && u.exp * 1000 <= Date.now()) {
                u = null;            // it has expired
                markEnded();
            }
            if (!u) removeCookie('user_token', { path: '/' });
        } else if (had.current && !leaving.current) {
            markEnded();             // the cookie ran out
        }
        if (u) {
            had.current = true;
            leaving.current = false;
        }
        setUser(u);
    }, [token, removeCookie]);

    // Without a session every page but sign-in and set-up goes to the login page (after a sign-out too). Replace, so
    // Back does not return to a page that cannot show.
    useEffect(() => {
        if (!token && !OPEN.includes(pathname)) router.replace('/login');
    }, [token, pathname, router]);

    const logout = () => {
        // The cookie is set site-wide, so remove it site-wide; the effect above then goes to the login page.
        leaving.current = true
        removeCookie('user_token', { path: '/' })
        setUser(null)
    }

    // A sign-in the NMS no longer accepts (it expired, or the NMS was reinstalled with a new key) goes back to the
    // login page, instead of leaving every page empty. Only the NMS's own refusal counts ("auth failed: ..."): a 401
    // that the deploy agent or TOSSI Agents send through is about their token, not this sign-in.
    const signOut = useRef(logout);
    signOut.current = logout;
    useEffect(() => {
        const orig = window.fetch;
        window.fetch = async (...args: Parameters<typeof fetch>) => {
            const res = await orig(...args);
            if (res.status === 401) {
                const url = typeof args[0] === "string" ? args[0] : args[0] instanceof Request ? args[0].url : String(args[0]);
                if (url.includes("/api/") || url.includes("/config/")) {
                    res.clone().json().then((b) => {
                        if (typeof b?.error === "string" && b.error.startsWith("auth failed")) {
                            markEnded();
                            signOut.current();
                        }
                    }).catch(() => undefined);
                }
            }
            return res;
        };
        return () => {
            window.fetch = orig;
        };
    }, []);

    // A page that needs a session shows nothing until this tab knows it has one (live 2026-12-05: a first visit showed the
    // prebuilt Overview for 1-2 s, while the page's code loaded, and only then went to the login page). `mounted`: the
    // prebuilt page and the first render in the browser agree (both empty), and the session is read only after.
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);
    const show = OPEN.includes(pathname) || (mounted && !!token);

    return (
        <AuthContext.Provider value={{ user, logout }}>
            {show ? children : null}
        </AuthContext.Provider>
    );
};

export const useAuth = () => useContext(AuthContext);
