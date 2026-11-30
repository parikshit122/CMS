import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useTheme } from "../../context/ThemeContext";
import useInstitutionBranding from "../../hooks/useInstitutionBranding";
import PWAInstallButton from "../pwa/PWAInstallButton";

const NAV_ITEMS = [
  { to: "/", label: "Platform", match: "/" },
  { to: "/campus-map", label: "Campus Map", match: "/campus-map" },
  { to: "/transparency", label: "Transparency & SLA", match: "/transparency" },
  { to: "/report?spot=CAMPUS-CSLAB-02", label: "Try QR Spot", match: "/report" },
];

export default function Header() {
  const { theme, toggleTheme } = useTheme();
  const branding = useInstitutionBranding();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const isActive = (path) => location.pathname === path;
  const siteName = branding.platformName || "ComplaintSync";

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (e) => {
      if (e.key === "Escape") setMobileMenuOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileMenuOpen]);

  return (
    <header className="av-topbar">
      <div className="av-topbar__inner">
        {/* Zone 1: Single-line Brand Wordmark */}
        <Link
          to="/"
          className="av-brand"
          aria-label={`${siteName} Home`}
        >
          <img
            src="/icon.svg"
            alt=""
            className="av-brand__mark"
            width={30}
            height={30}
          />
          <span className="av-brand__name">{siteName}</span>
        </Link>

        {/* Zone 2: Concise Desktop Navigation */}
        <nav className="av-nav" aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => (
            <Link
              key={item.match}
              to={item.to}
              className={`av-nav__link ${isActive(item.match) ? "is-active" : ""}`}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        {/* Zone 3: Compact Actions + Mobile Menu Toggle */}
        <div className="av-topbar__actions">
          <PWAInstallButton compact />

          <button
            type="button"
            className="av-icon-btn"
            onClick={toggleTheme}
            aria-label={`Switch to ${theme === "dark" ? "Light" : "Dark"} mode`}
            title={`Switch to ${theme === "dark" ? "Light" : "Dark"} mode`}
          >
            <i className={`bx ${theme === "dark" ? "bx-sun" : "bx-moon"}`} aria-hidden="true" />
          </button>

          <button
            type="button"
            className="av-btn av-btn--primary av-btn--compact av-signin-btn"
            onClick={() => navigate("/auth", { state: { panel: "login" } })}
          >
            Sign In
          </button>

          <button
            type="button"
            className="av-icon-btn av-mobile-menu-btn"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-expanded={mobileMenuOpen}
            aria-controls="mobile-primary-nav"
            aria-label={mobileMenuOpen ? "Close navigation menu" : "Open navigation menu"}
          >
            <i className={`bx ${mobileMenuOpen ? "bx-x" : "bx-menu"}`} aria-hidden="true" />
          </button>
        </div>
      </div>

      {mobileMenuOpen && (
        <nav
          id="mobile-primary-nav"
          className="av-mobile-drawer"
          aria-label="Mobile navigation"
        >
          <div className="av-mobile-drawer__inner">
            {NAV_ITEMS.map((item) => (
              <Link
                key={item.match}
                to={item.to}
                className={`av-mobile-drawer__link ${isActive(item.match) ? "is-active" : ""}`}
                onClick={() => setMobileMenuOpen(false)}
              >
                <span>{item.label}</span>
                <i className="bx bx-chevron-right" aria-hidden="true" />
              </Link>
            ))}
          </div>
        </nav>
      )}
    </header>
  );
}
