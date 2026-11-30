import { useState, useRef, useEffect } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { useSelector, useDispatch } from "react-redux";
import { logout } from "../redux/slices/authSlice";

export default function Navbar() {
  const { user } = useSelector((state) => state.auth);
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const dropdownRef = useRef(null);
  const accountButtonRef = useRef(null);
  const navRef = useRef(null);
  const navButtonRef = useRef(null);

  const linkClass = ({ isActive }) => (isActive ? "nav-link active-link" : "nav-link");

  const handleLogout = () => {
    setDropdownOpen(false);
    setMobileOpen(false);
    dispatch(logout());
    navigate("/login");
  };

  const goTo = (path) => {
    setDropdownOpen(false);
    setMobileOpen(false);
    navigate(path);
  };

  const handleNavClick = () => {
    setMobileOpen(false);
    setDropdownOpen(false);
  };

  const toggleMobileMenu = () => {
    setDropdownOpen(false);
    setMobileOpen((open) => !open);
  };

  const toggleAccountMenu = () => {
    setMobileOpen(false);
    setDropdownOpen((open) => !open);
  };

  useEffect(() => {
    function handlePointerDown(event) {
      if (dropdownOpen && !dropdownRef.current?.contains(event.target)) {
        setDropdownOpen(false);
      }
      if (mobileOpen && !navRef.current?.contains(event.target) && !navButtonRef.current?.contains(event.target)) {
        setMobileOpen(false);
      }
    }
    function handleEscape(event) {
      if (event.key !== "Escape") return;
      if (dropdownOpen) {
        setDropdownOpen(false);
        accountButtonRef.current?.focus();
      } else if (mobileOpen) {
        setMobileOpen(false);
        navButtonRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [dropdownOpen, mobileOpen]);

  return (
    <header className="top-bar">
      <div className="nav-shell">
        <Link className="brand" to="/" onClick={handleNavClick} aria-label="SafeCircle home">
          <div className="brand-icon-wrapper">
            <svg
              className="brand-shield"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              <path d="M9 12l2 2 4-4" stroke="currentColor" strokeWidth="2.5" />
            </svg>
          </div>
          <span className="brand-name">
            SafeCircle
          </span>
        </Link>

        <button
          type="button"
          ref={navButtonRef}
          className={`mobile-menu-btn ${mobileOpen ? "open" : ""}`}
          onClick={toggleMobileMenu}
          aria-label="Toggle navigation menu"
          aria-expanded={mobileOpen}
          aria-controls="primary-nav"
        >
          <span></span>
          <span></span>
          <span></span>
        </button>

        <nav className={`nav-links${mobileOpen ? " open" : ""}`} ref={navRef} id="primary-nav" aria-label="Primary">
          <NavLink to="/" className={linkClass} onClick={handleNavClick}>
            Safety center
          </NavLink>

          <NavLink to="/volunteer-register" className={linkClass} onClick={handleNavClick}>
            Volunteer program
          </NavLink>
          <NavLink to="/volunteer-dashboard" className={linkClass} onClick={handleNavClick}>
            Volunteer dashboard
          </NavLink>
          <NavLink to="/evidence" className={linkClass} onClick={handleNavClick}>
            Evidence Vault
          </NavLink>

          {user?.role === "admin" && (
            <NavLink to="/admin-dashboard" className={linkClass} onClick={handleNavClick}>
              Admin dashboard
            </NavLink>
          )}
          {!user && (
            <div className="nav-account-actions">
              <NavLink to="/login" className={linkClass} onClick={handleNavClick}>
                Sign in
              </NavLink>
              <NavLink to="/signup" className="nav-link nav-link--primary" onClick={handleNavClick}>
                Create account
              </NavLink>
            </div>
          )}
        </nav>

        {user && (
          <div className="profile-container" ref={dropdownRef}>
            <button
              type="button"
              ref={accountButtonRef}
              className="profile-avatar"
              onClick={toggleAccountMenu}
              aria-label="Account options"
              aria-expanded={dropdownOpen}
              aria-controls={dropdownOpen ? "account-options" : undefined}
              title={user.name || "User profile"}
            >
              {user.name?.[0]?.toUpperCase() || "U"}
            </button>

            {dropdownOpen && (
              <div className="profile-dropdown" id="account-options">
                <div className="profile-dropdown-header">
                  <div className="profile-avatar profile-avatar--sm">
                    {user.name?.[0]?.toUpperCase() || "U"}
                  </div>
                  <div className="profile-dropdown-userinfo">
                    <div className="profile-dropdown-name">{user.name}</div>
                    <div className="profile-dropdown-email">{user.email}</div>
                    <span className={`profile-role-tag profile-role-tag--${user.role || "user"}`}>
                      {user.role ? user.role.toUpperCase() : "MEMBER"}
                    </span>
                  </div>
                </div>

                <div className="profile-dropdown-menu">
                  <button type="button" className="profile-dropdown-item" onClick={() => goTo("/profile")}>
                    <span>My profile</span>
                  </button>
                  <button type="button" className="profile-dropdown-item" onClick={() => goTo("/evidence")}>
                    <span>Evidence Vault</span>
                  </button>
                  <button type="button" className="profile-dropdown-item" onClick={() => goTo("/volunteer-dashboard")}>
                    <span>Volunteer dashboard</span>
                  </button>
                  {user.role === "admin" && (
                    <button type="button" className="profile-dropdown-item" onClick={() => goTo("/admin-dashboard")}>
                      <span>Admin dashboard</span>
                    </button>
                  )}
                  <div className="profile-dropdown-divider"></div>
                  <button
                    type="button"
                    className="profile-dropdown-item profile-dropdown-logout"
                    onClick={handleLogout}
                  >
                    <span>Sign out</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </header>
  );
}
