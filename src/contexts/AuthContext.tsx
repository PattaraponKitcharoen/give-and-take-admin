import { createContext, useContext, useEffect, useState } from 'react';
import { auth, db } from '../firebase/config';
import { onAuthStateChanged } from 'firebase/auth';
import type { User } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';

interface AuthContextType {
  currentUser: User | null;
  // users/{uid}.role == 'admin' — the same check firestore.rules uses.
  isAdmin: boolean;
  isLoading: boolean;
}

const AuthContext = createContext<AuthContextType>({ currentUser: null, isAdmin: false, isLoading: true });

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => useContext(AuthContext);

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
  const [state, setState] = useState<AuthContextType>({ currentUser: null, isAdmin: false, isLoading: true });

  useEffect(() => {
    // Firebase keeps the session; look up the role whenever it changes.
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      let isAdmin = false;
      if (user) {
        try {
          const snap = await getDoc(doc(db, 'users', user.uid));
          isAdmin = snap.exists() && snap.data().role === 'admin';
        } catch (error) {
          console.error('ตรวจสอบสิทธิ์ไม่สำเร็จ:', error);
        }
      }
      setState({ currentUser: user, isAdmin, isLoading: false });
    });
    return unsubscribe;
  }, []);

  return (
    <AuthContext.Provider value={state}>
      {!state.isLoading && children}
    </AuthContext.Provider>
  );
};
