// server/middleware/validate.js
// Phase 3: Zod-based request body validation middleware.
// Usage: router.post("/route", validate(schema), handler)
// On failure returns a structured 400 with field-level error details.

const { ZodError } = require("zod");

function validate(schema) {
  return (req, res, next) => {
    try {
      req.body = schema.parse(req.body);
      next();
    } catch (err) {
      if (err instanceof ZodError) {
        const issues = err.issues || err.errors || [];
        return res.status(400).json({
          success: false,
          message: issues[0]?.message || "Validation failed",
          errors: issues.map((e) => ({
            field: e.path.join("."),
            message: e.message,
          })),
        });
      }
      next(err);
    }
  };
}

module.exports = validate;
