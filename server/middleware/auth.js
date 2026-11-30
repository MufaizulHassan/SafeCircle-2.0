const jwt = require("jsonwebtoken");
const User = require("../models/User");

function decodeSession(token) {
  const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"] });
  if (decoded.aud || typeof decoded.id !== "string" || !/^[a-f0-9]{24}$/i.test(decoded.id)) {
    throw new Error("Invalid session token");
  }
  return decoded;
}

function sessionMatchesUser(decoded, user) {
  return user && (decoded.sv ?? 0) === (user.sessionVersion ?? 0);
}

async function protect(req, res, next) {
  try {
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || "")?.[1];
    if (!token) {
      return res.status(401).json({ success: false, message: "No token provided" });
    }

    const decoded = decodeSession(token);
    const user = await User.findById(decoded.id).select("-password");

    if (!sessionMatchesUser(decoded, user)) {
      return res.status(401).json({
        success: false,
        message: "Invalid or expired token",
      });
    }

    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({
      success: false,
      message: "Invalid or expired token",
    });
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: "Access denied",
      });
    }

    next();
  };
}

module.exports = { protect, requireRole, decodeSession, sessionMatchesUser };
