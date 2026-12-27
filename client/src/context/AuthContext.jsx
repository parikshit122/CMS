import { createContext, useContext, useState, useEffect } from "react";
import API from "../services/api";

const AuthContext = createContext();

const isDev = import.meta.env.DEV;

export const AuthProvider = ({ children }) => {
  const [user, setUser]       = useState(null);
  const [loading, setLoading] = useState(true);

  // ── Restore session from localStorage on mount ────────
  useEffect(() => {
    try {
      const storedUser  = localStorage.getItem("user");
      const storedToken = localStorage.getItem("accessToken");

      if (
        storedUser  &&
        storedUser  !== "undefined" &&
        storedUser  !== "null"      &&
        storedToken
      ) {
        setUser(JSON.parse(storedUser));
      }
    } catch (err) {
      if (isDev) console.error("Failed to restore session:", err);
      localStorage.removeItem("user");
    } finally {
      setLoading(false);
    }
  }, []);

  // ── Listen for user-updated events ───────────────────
  useEffect(() => {
    const reloadUser = () => {
      try {
        const storedRaw = localStorage.getItem("user");
        const token = localStorage.getItem("accessToken");
        if (!storedRaw || storedRaw === "undefined" || storedRaw === "null" || !token) {
          setUser(null);
          return;
        }
        setUser(JSON.parse(storedRaw));
      } catch (err) {
        if (isDev) console.error("Failed to reload user:", err);
        setUser(null);
      }
    };

    window.addEventListener("user-updated", reloadUser);
    window.addEventListener("storage",      reloadUser);

    return () => {
      window.removeEventListener("user-updated", reloadUser);
      window.removeEventListener("storage",      reloadUser);
    };
  }, []);

  // The refresh token is delivered by the server as an httpOnly cookie and
  // is intentionally NOT stored in localStorage. (Callers may still pass it
  // as a third argument for API compatibility; it is never persisted.)
  const login = (userData, accessToken) => {
    if (!userData || !accessToken) {
      if (isDev) console.error("Invalid login data");
      return;
    }
    localStorage.removeItem("refreshToken"); // purge any legacy persisted token
    localStorage.setItem("accessToken",  accessToken);
    localStorage.setItem("user",         JSON.stringify(userData));
    setUser(userData);
  };

  const updateUser = (userData) => {
    if (!userData) return;
    localStorage.setItem("user", JSON.stringify(userData));
    setUser(userData);
    window.dispatchEvent(new Event("user-updated"));
  };

  const logout = async () => {
    const accessToken = localStorage.getItem("accessToken");

    if (accessToken) {
      try {
        // Refresh token is invalidated server-side from the httpOnly cookie.
        await API.post(
          "/auth/logout",
          {},
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
      } catch {
        // Always proceed with local session cleanup even if network/token already expired
      }
    }

    localStorage.removeItem("user");
    localStorage.removeItem("accessToken");
    localStorage.removeItem("refreshToken");
    setUser(null);
    window.dispatchEvent(new Event("user-updated"));
  };

  const refreshAccessToken = async () => {
    try {
      // Refresh token travels in the httpOnly cookie (withCredentials).
      const response = await API.post("/auth/refresh-token", {});
      localStorage.setItem("accessToken", response.data.accessToken);
      return response.data.accessToken;
    } catch {
      logout();
      return null;
    }
  };

  return (
    <AuthContext.Provider
      value={{ user, loading, login, logout, updateUser, refreshAccessToken }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);