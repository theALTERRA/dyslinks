const { Router } = require("express");

const validators = require("../handlers/validators.handler");
const helpers = require("../handlers/helpers.handler");
const asyncHandler = require("../utils/asyncHandler");
const locals = require("../handlers/locals.handler");
const auth = require("../handlers/auth.handler");
const utils = require("../utils");
const env = require("../env");

const router = Router();

router.post(
  "/login",
  locals.viewTemplate("partials/auth/form"),
  auth.featureAccess([!env.DISALLOW_LOGIN_FORM]),
  validators.login,
  asyncHandler(helpers.verify),
  helpers.rateLimit({ window: 60, limit: 5 }),
  helpers.rateLimit({
    window: 300,
    limit: 10,
    keyFn: (req) => typeof req.body?.email === "string" ? `login-acct:${req.body.email.trim().toLowerCase()}` : null,
  }),
  asyncHandler(auth.local),
  asyncHandler(auth.login)
);

router.post(
  "/logout",
  helpers.rateLimit({ window: 60, limit: 20 }),
  asyncHandler(auth.logout)
);

router.post(
  "/signup",
  locals.viewTemplate("partials/auth/signup_form"),
  auth.featureAccess([!env.DISALLOW_REGISTRATION]),
  validators.signup,
  asyncHandler(helpers.verify),
  helpers.rateLimit({ window: 60, limit: 5 }),
  validators.signupEmailTaken,
  asyncHandler(helpers.verify),
  asyncHandler(auth.signup)
);

router.post(
  "/create-admin",
  locals.viewTemplate("partials/auth/form_admin"),
  validators.createAdmin,
  asyncHandler(helpers.verify),
  helpers.rateLimit({ window: 60, limit: 5 }),
  asyncHandler(auth.createAdminUser)
);

router.post(
  "/change-password",
  locals.viewTemplate("partials/settings/change_password"),
  asyncHandler(auth.jwt),
  validators.changePassword,
  asyncHandler(helpers.verify),
  helpers.rateLimit({ window: 60, limit: 5 }),
  asyncHandler(auth.changePassword)
);

router.post(
  "/change-email",
  locals.viewTemplate("partials/settings/change_email"),
  asyncHandler(auth.jwt),
  auth.featureAccess([env.MAIL_ENABLED]),
  validators.changeEmail,
  asyncHandler(helpers.verify),
  helpers.rateLimit({ window: 60, limit: 3 }),
  asyncHandler(auth.changeEmailRequest)
);

router.post(
  "/apikey",
  locals.viewTemplate("partials/settings/apikey"),
  asyncHandler(auth.jwt),
  (req, res, next) => {
    res.locals.user = utils.sanitize.user_view(req.user);
    next();
  },
  helpers.rateLimit({ window: 60, limit: 10 }),
  asyncHandler(auth.generateApiKey)
);

router.post(
  "/reset-password",
  locals.viewTemplate("partials/reset_password/request_form"),
  auth.featureAccess([env.MAIL_ENABLED]),
  validators.resetPassword,
  asyncHandler(helpers.verify),
  helpers.rateLimit({ window: 60, limit: 3 }),
  helpers.rateLimit({
    window: 300,
    limit: 5,
    keyFn: (req) => typeof req.body?.email === "string" ? `reset-acct:${req.body.email.trim().toLowerCase()}` : null,
  }),
  asyncHandler(auth.resetPassword)
);

router.post(
  "/new-password",
  locals.viewTemplate("partials/reset_password/new_password_form"),
  locals.newPassword,
  validators.newPassword,
  asyncHandler(helpers.verify),
  helpers.rateLimit({ window: 60, limit: 5 }),
  asyncHandler(auth.newPassword)
);

router.post(
  "/verify",
  helpers.rateLimit({ window: 60, limit: 10 }),
  validators.verifyAccount,
  asyncHandler(helpers.verify),
  asyncHandler(auth.verifyConfirm)
);

router.post(
  "/verify-email",
  helpers.rateLimit({ window: 60, limit: 10 }),
  validators.verifyChangeEmail,
  asyncHandler(helpers.verify),
  asyncHandler(auth.changeEmailConfirm)
);

module.exports = router;
