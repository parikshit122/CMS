import { Link } from "react-router-dom";
import "../../styles/Footer.css";
import useInstitutionBranding from "../../hooks/useInstitutionBranding";

function Footer() {
  const branding = useInstitutionBranding();
  const siteName = branding.platformName || "ComplaintSync";

  return (
    <footer className="footer">
      <div className="footer-container">
        <div className="footer-col footer-brand">
          <Link to="/" className="footer-logo-link">
            <img src="/icon.svg" alt="" width={28} height={28} className="footer-logo-mark" />
            <span className="footer-logo">{siteName}</span>
          </Link>
          <p className="footer-desc">
            Unified smart campus grievance redressal, multi-floor indoor wayfinding,
            QR spot reporting, and real-time SLA transparency in an installable PWA.
          </p>
          <p className="copyright">
            © 2026 {siteName}. Smart Campus Governance Platform.
          </p>
        </div>

        <div className="footer-col">
          <h4 className="footer-title">Platform</h4>
          <ul className="footer-links">
            <li><Link to="/">Overview</Link></li>
            <li><Link to="/campus-map">Interactive Campus Map</Link></li>
            <li><Link to="/transparency">Live SLA Leaderboard</Link></li>
            <li><Link to="/report?spot=CAMPUS-CSLAB-02">QR Spot Reporting</Link></li>
          </ul>
        </div>

        <div className="footer-col">
          <h4 className="footer-title">Access</h4>
          <ul className="footer-links">
            <li><Link to="/auth" state={{ panel: "login" }}>Sign In</Link></li>
            <li><Link to="/auth" state={{ panel: "register" }}>Create Account</Link></li>
            <li><Link to="/lost-found">Lost &amp; Found Recovery</Link></li>
            <li><Link to="/submit">File a Grievance</Link></li>
          </ul>
        </div>
      </div>
    </footer>
  );
}

export default Footer;