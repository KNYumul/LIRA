import { useEffect, useRef, useState } from "react";
import { Navigate, Route, Routes, useLocation, Outlet } from "react-router-dom";
import WelcomePage from "./pages/WelcomePage";
import FaqSection from "./pages/FaqSection";
import Header from "./components/Header";
import Footer from "./components/Footer";
import AdminLoginPage from "./pages/Admin-LoginPage";
import LoginPage from "./pages/LoginPage";
import VerifyEmailPage from "./pages/VerifyEmailPage";
import PasswordResetPage from "./pages/PasswordResetPage";
import PrivacyPolicy from "./pages/PrivacyPolicy";
import TermsOfUse from "./pages/TermsOfUse";
import StoryMode from "./pages/StoryMode";
import TeacherDashboardPage from "./pages/TeacherPages/TeacherDashboard";
import AdminPage from "./pages/AdminTeacherDashboard";

// Newly inserted pages — standalone screens, not part of the public site.
import Category from "./pages/Category";
import FlashcardDifficulty from "./pages/FlashcardDifficulty";
import FlashcardSession from "./pages/FlashcardSession";
import BeginningReader from "./pages/BeginningReader";
import { clearSession, endSession, getSession } from "./utils/session";
import StudentInactivityAlert from "./components/StudentInactivityAlert";
import DesktopOnly from "./components/DesktopOnly";

const PAGE_TITLES = {
  "/": "Home",
  "/help-center": "Help Center",
  "/login": "Login",
  "/verify-email": "Verify Email",
  "/forgot-password": "Forgot Password",
  "/reset-password": "Reset Password",
  "/admin/login": "Admin Login",
  "/privacy-policy": "Privacy Policy",
  "/terms-of-use": "Terms of Use",
  "/category": "Choose an Activity",
  "/story-mode": "Story Mode",
  "/flashcards": "Flashcards",
  "/flashcards/easy": "Easy Flashcards",
  "/flashcards/medium": "Medium Flashcards",
  "/flashcards/hard": "Hard Flashcards",
  "/teacher": "Teacher Dashboard",
  "/admin": "Admin Dashboard",
};

function PageTitle() {
  const { pathname } = useLocation();

  useEffect(() => {
    const path = pathname.replace(/\/+$/, "").toLowerCase() || "/";
    const title = PAGE_TITLES[path] || (path.startsWith("/flashcards/") ? "Flashcards" : "");
    document.title = title ? `${title} | LIRA` : "LIRA";
  }, [pathname]);

  return null;
}

function ScrollToHash() {
  const { hash, pathname } = useLocation();

  useEffect(() => {
    if (!hash) {
      window.scrollTo(0, 0);
      return;
    }

    requestAnimationFrame(() => {
      document.querySelector(hash)?.scrollIntoView({ behavior: "smooth" });
    });
  }, [hash, pathname]);

  return null;
}

function BrowserBackLogout() {
  const { pathname } = useLocation();
  const historyIndex = useRef(window.history.state?.idx);

  useEffect(() => {
    // React Router stores a monotonically increasing index in history state.
    // A lower index means the browser Back button was used.
    const logoutOnBack = (event) => {
      const nextIndex = event.state?.idx;
      if (typeof historyIndex.current === "number" && typeof nextIndex === "number" && nextIndex < historyIndex.current && getSession()) {
        endSession();
      }
      historyIndex.current = nextIndex;
    };

    window.addEventListener("popstate", logoutOnBack);
    return () => window.removeEventListener("popstate", logoutOnBack);
  }, []);

  useEffect(() => {
    historyIndex.current = window.history.state?.idx;
  }, [pathname]);

  return null;
}

// Wraps the existing public/marketing pages with the site-wide Header + Footer,
// exactly as before. Nothing about these routes changed.
function PublicLayout() {
  return (
    <>
      <Header />
      <Outlet />
      <Footer />
    </>
  );
}

function ProtectedRoute({ role, children }) {
  const session = getSession();
  const token = session?.role === role ? session.token : null;
  const { pathname } = useLocation();
  const [verification, setVerification] = useState(null);
  const [, setHistoryRestore] = useState(0);

  useEffect(() => {
    // A browser can restore this page from its back/forward cache without
    // remounting React. Force a render so the current stored session is read.
    const checkRestoredPage = () => setHistoryRestore((value) => value + 1);
    window.addEventListener("pageshow", checkRestoredPage);
    window.addEventListener("popstate", checkRestoredPage);
    return () => {
      window.removeEventListener("pageshow", checkRestoredPage);
      window.removeEventListener("popstate", checkRestoredPage);
    };
  }, []);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    let checking = false;
    const checkSession = async () => {
      if (checking || controller.signal.aborted) return;
      checking = true;
      try {
        const response = await fetch(`${import.meta.env.VITE_API_URL || ""}/api/auth/session?role=${role}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
      cache: "no-store",
        });
        const data = response.ok ? await response.json() : null;
        if (!controller.signal.aborted) {
          if (response.status === 401 || response.status === 403) {
            if (getSession()?.token === token) clearSession();
            setVerification({ token, role, pathname, allowed: false });
          } else if (response.ok) {
            setVerification({ token, role, pathname, allowed: data?.role === role });
          }
        }
      } catch {
        // Retry transient connection failures without discarding the login.
      } finally {
        checking = false;
      }
    };
    void checkSession();
    const interval = window.setInterval(checkSession, 5000);
    window.addEventListener("focus", checkSession);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      window.removeEventListener("focus", checkSession);
    };
  }, [token, role, pathname]);

  if (!token) return <Navigate to={role === "admin" ? "/admin/login" : role === "teacher" ? "/login?portal=teacher" : "/login"} replace />;
  if (verification?.token !== token || verification?.role !== role || verification?.pathname !== pathname) {
    return (
      <div className="session-check" role="status" aria-live="polite">
        <span className="session-check__spinner" aria-hidden="true" />
        <span>Checking session...</span>
      </div>
    );
  }
  return verification.allowed ? children : <Navigate to={role === "admin" ? "/admin/login" : role === "teacher" ? "/login?portal=teacher" : "/login"} replace />;
}

function App() {
  return (
    <>
      <PageTitle />
      <ScrollToHash />
      <BrowserBackLogout />
      <StudentInactivityAlert />
      <Routes>
        {/* ---------- Existing public site (unchanged) ---------- */}
        <Route element={<PublicLayout />}>
          <Route path="/" element={<WelcomePage />} />
          <Route path="/help-center" element={<FaqSection />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/verify-email" element={<VerifyEmailPage />} />
          <Route path="/forgot-password" element={<PasswordResetPage key="forgot" />} />
          <Route path="/reset-password" element={<PasswordResetPage key="reset" reset />} />
          <Route path="/admin/login" element={<AdminLoginPage />} />
          <Route path="/privacy-policy" element={<PrivacyPolicy />} />
          <Route path="/terms-of-use" element={<TermsOfUse />} />
        </Route>

        {/* ---------- Newly inserted pages (standalone, own header) ---------- */}
        <Route element={<ProtectedRoute role="student"><Outlet /></ProtectedRoute>}>
          <Route path="/category" element={<Category />} />
          <Route path="/story-mode" element={<StoryMode />} />
          <Route path="/flashcards" element={<FlashcardDifficulty />} />
          <Route path="/flashcards/:difficulty" element={<FlashcardSession />} />
          <Route path="/beginning-reader" element={<BeginningReader />} />
        </Route>
        <Route path="/teacher" element={<DesktopOnly><ProtectedRoute role="teacher"><TeacherDashboardPage /></ProtectedRoute></DesktopOnly>} />
        <Route path="/admin" element={<DesktopOnly><ProtectedRoute role="admin"><AdminPage /></ProtectedRoute></DesktopOnly>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  );
}

export default App;
