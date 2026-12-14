import './utils/rdkitLoader';
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { BrowserRouter } from "react-router-dom";
import { AuthProvider } from "@/context/auth";
import { BrandingProvider } from "@/context/branding";
import { initializeThemeMode, ThemeModeProvider } from "@/context/theme";
import { installAuthInterceptor } from "@/utils/authInterceptor";
import { APP_BASE_PATH } from "@/utils/appEnv";
import { installStorageNamespace } from "@/utils/storageNamespace";
// Keep Bootstrap before Tailwind. Marketing uses its components and the
// dashboard relies on its global spacing utilities. Only the CSS is needed.
import "bootstrap/dist/css/bootstrap.min.css";
import "@fontsource-variable/roboto";
import "./tailwind.css";

// Auto-redirect to sign-in when any same-origin API call returns 401 (expired/invalid token).
installAuthInterceptor();
// On the /staging/ build, transparently namespace every localStorage /
// sessionStorage key so staging and production never read or clear each
// other's sessions on the shared origin. No-op on the production build.
if (APP_BASE_PATH) installStorageNamespace(window.Storage);
initializeThemeMode();

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <BrowserRouter basename={APP_BASE_PATH || undefined}>
      <ThemeModeProvider>
        <AuthProvider>
          <BrandingProvider>
            <App />
          </BrandingProvider>
        </AuthProvider>
      </ThemeModeProvider>
    </BrowserRouter>
  </React.StrictMode>
);
