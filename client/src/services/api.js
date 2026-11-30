import axios from "axios";
import { API_URL } from "../utils/constants";

const API_BASE_URL = API_URL;

const API = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
  timeout: 35000,
});

export const isStandalonePwa = () => {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia?.("(display-mode: standalone)")?.matches ||
    window.navigator?.standalone === true
  );
};

export const isNetworkLevelError = (err) => {
  if (!err) return false;
  return (
    !err.response &&
    (err.code === "ERR_NETWORK" ||
      err.code === "ECONNABORTED" ||
      err.message === "Network Error")
  );
};

export const getNetworkErrorMessage = (err) => {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return "You appear to be offline. Please check your internet connection and try again.";
  }

  const host = typeof window !== "undefined" ? window.location.hostname : "";
  if (isStandalonePwa() && host.endsWith(".run.app")) {
    return "Could not reach the server from the installed preview app. Please refresh or open the Shared App URL in your browser to reconnect.";
  }

  if (err?.code === "ECONNABORTED") {
    return "The server took too long to respond (it may be waking up). Please try again in a few seconds.";
  }

  return "Cannot connect to server. Please check your internet connection and try again.";
};

API.interceptors.request.use((config) => {
  const token = localStorage.getItem("accessToken");
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }

  if (config.data instanceof FormData) {
    delete config.headers["Content-Type"];
  } else if (!config.headers["Content-Type"]) {
    config.headers["Content-Type"] = "application/json";
  }

  return config;
});

API.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config || {};

    if (error.response?.status === 503 && error.response?.data?.maintenance) {
      const message =
        error.response.data.message || "Site is under maintenance.";
      localStorage.setItem("maintenanceMessage", message);

      if (!window.location.pathname.includes("/maintenance")) {
        window.location.replace("/maintenance");
      }
      return Promise.reject(error);
    }

    // Retry once on transient cold-start / wake-from-sleep network or gateway errors
    const status = error.response?.status;
    const isTransientGateway =
      status === 502 ||
      status === 504 ||
      (status === 503 && !error.response?.data?.maintenance);

    if (
      (isNetworkLevelError(error) || isTransientGateway) &&
      !originalRequest._networkRetry &&
      (typeof navigator === "undefined" || navigator.onLine !== false)
    ) {
      originalRequest._networkRetry = true;
      await new Promise((resolve) => setTimeout(resolve, 900));
      return API(originalRequest);
    }

    if (
      error.response?.status === 401 &&
      !originalRequest._retry &&
      !originalRequest.url?.includes("/auth/login") &&
      !originalRequest.url?.includes("/auth/register") &&
      !originalRequest.url?.includes("/auth/social-login") &&
      !originalRequest.url?.includes("/auth/refresh-token")
    ) {
      originalRequest._retry = true;

      try {
        const refreshToken = localStorage.getItem("refreshToken");
        if (!refreshToken) throw new Error("No refresh token");

        const response = await axios.post(
          `${API_BASE_URL}/auth/refresh-token`,
          { refreshToken },
          { withCredentials: true, timeout: 15000 },
        );

        const newAccessToken = response.data.accessToken;
        localStorage.setItem("accessToken", newAccessToken);
        originalRequest.headers.Authorization = `Bearer ${newAccessToken}`;

        return API(originalRequest);
      } catch (refreshErr) {
        localStorage.removeItem("accessToken");
        localStorage.removeItem("refreshToken");
        localStorage.removeItem("user");

        if (!window.location.pathname.includes("/auth")) {
          window.location.replace("/auth");
        }
        return Promise.reject(refreshErr);
      }
    }

    return Promise.reject(error);
  },
);

export default API;
