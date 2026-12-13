import { createContext, useContext, ReactNode } from "react";
import { useAuthActions, useAuthToken } from "@convex-dev/auth/react";
import { useConvexAuth, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";

// User type
export interface User {
  id: string;
  email: string;
  name: string;
  picture?: string;
  organizationId?: string;
  role?: 'user' | 'admin' | 'staff' | 'caller' | 'super_admin';
  /** Runs the Lead Market (staff or the owner). */
  isStaff?: boolean;
}

interface AuthContextType {
  user: User | null;
  session: { user: User; access_token: string } | null;
  isLoading: boolean;
  signInWithGoogle: () => Promise<void>;
  /** Resolves to whether the session is open. False means a code was emailed and must come back through flow 'email-verification'. */
  signInWithPassword: (params: {
    email: string;
    password?: string;
    flow: 'signIn' | 'signUp' | 'email-verification';
    name?: string;
    code?: string;
  }) => Promise<{ signingIn: boolean }>;
  /** The one-tap link from a lead buyer's approval email. False for a link that is used, expired or unknown. */
  signInWithLink: (token: string) => Promise<boolean>;
  /** Email and a 6-digit code, no password. Without a code it emails one (resolves false); with the right code it signs in (true). */
  signInWithCode: (params: { email: string; code?: string }) => Promise<boolean>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

// A protected route that forwards staff to Ops and everyone else to their company.
const AFTER_SIGN_IN = '/home';

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const { isLoading: authLoading, isAuthenticated } = useConvexAuth();
  const token = useAuthToken();
  const { signIn, signOut: convexSignOut } = useAuthActions();
  const me = useQuery(api.users.me, isAuthenticated ? {} : "skip");

  // Signed in but the profile hasn't loaded yet still counts as loading.
  const isLoading = authLoading || (isAuthenticated && me === undefined);
  const user: User | null = isAuthenticated && me ? me : null;

  const signInWithGoogle = async () => {
    try {
      // Keep ?next= through the round trip so they land where they were headed.
      const next = new URLSearchParams(window.location.search).get('next');
      await signIn('google', { redirectTo: next ? `${AFTER_SIGN_IN}?next=${encodeURIComponent(next)}` : AFTER_SIGN_IN });
    } catch (error) {
      console.error('Error initiating Google sign-in:', error);
    }
  };

  const signInWithPassword: AuthContextType['signInWithPassword'] = async ({ email, password, flow, name, code }) => {
    const result = await signIn('password', {
      email,
      flow,
      ...(password !== undefined ? { password } : {}),
      ...(name ? { name } : {}),
      ...(code ? { code } : {}),
    });
    return { signingIn: result.signingIn };
  };

  const signInWithLink: AuthContextType['signInWithLink'] = async (token) => (await signIn('buyer-link', { token })).signingIn;

  const signInWithCode: AuthContextType['signInWithCode'] = async ({ email, code }) => (await signIn('email-code', { email, ...(code ? { code } : {}) })).signingIn;

  const signOut = async () => {
    await convexSignOut();
    window.location.href = '/';
  };

  const value: AuthContextType = {
    user,
    session: user ? { user, access_token: token ?? '' } : null,
    isLoading,
    signInWithGoogle,
    signInWithPassword,
    signInWithLink,
    signInWithCode,
    signOut,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
};
