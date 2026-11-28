export default function Footer() {
  return (
    <footer className="footer">
      <div className="footer-content">
        <div className="footer-brand-section">
          <span className="footer-brand">
            SafeCircle
          </span>
          <span className="footer-tagline">
            Community emergency response
          </span>
        </div>

        <div className="footer-meta">
          <span className="footer-copyright">
            &copy; {new Date().getFullYear()} SafeCircle
          </span>
        </div>
      </div>
    </footer>
  );
}
