const { Router } = require("express");

const validators = require("../handlers/validators.handler");
const helpers = require("../handlers/helpers.handler");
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
  helpers.verify,
  helpers.rateLimit({ window: 60, limit: 5 }),
  helpers.rateLimit({
    window: 300,
    limit: 10,
    keyFn: (req) => typeof req.body?.email === "string" ? `login-acct:${req.body.email.trim().toLowerCase()}` : null,
  }),
  auth.local,
  auth.login
);

router.post(
  "/logout",
  helpers.rateLimit({ window: 60, limit: 20 }),
  auth.logout
);

router.post(
  "/signup",
  locals.viewTemplate("partials/auth/signup_form"),
  auth.featureAccess([!env.DISALLOW_REGISTRATION]),
  helpers.requireAdminSetup,
  validators.signup,
  helpers.verify,
  helpers.rateLimit({ window: 60, limit: 5 }),
  validators.signupEmailTaken,
  helpers.verify,
  auth.signup
);

router.post(
  "/create-admin",
  locals.viewTemplate("partials/auth/form_admin"),
  validators.createAdmin,
  helpers.verify,
  helpers.rateLimit({ window: 60, limit: 5 }),
  auth.createAdminUser
);

router.post(
  "/change-password",
  locals.viewTemplate("partials/settings/change_password"),
  auth.featureAccess([!env.DISALLOW_LOGIN_FORM]),
  auth.jwt,
  validators.changePassword,
  helpers.verify,
  helpers.rateLimit({ window: 60, limit: 5 }),
  auth.changePassword
);

router.post(
  "/change-email",
  locals.viewTemplate("partials/settings/change_email"),
  auth.featureAccess([env.MAIL_ENABLED, !env.DISALLOW_LOGIN_FORM]),
  auth.jwt,
  validators.changeEmail,
  helpers.verify,
  helpers.rateLimit({ window: 60, limit: 3 }),
  auth.changeEmailRequest
);

router.post(
  "/apikey",
  locals.viewTemplate("partials/settings/apikey"),
  auth.jwt,
  (req, res, next) => {
    res.locals.user = utils.sanitize.user_view(req.user);
    next();
  },
  helpers.rateLimit({ window: 60, limit: 10 }),
  auth.generateApiKey
);

router.delete(
  "/apikey",
  locals.viewTemplate("partials/settings/apikey_delete"),
  auth.jwt,
  (req, res, next) => {
    res.locals.user = utils.sanitize.user_view(req.user);
    next();
  },
  helpers.rateLimit({ window: 60, limit: 10 }),
  auth.revokeApiKey
);

router.post(
  "/reset-password",
  locals.viewTemplate("partials/reset_password/request_form"),
  auth.featureAccess([env.MAIL_ENABLED, !env.DISALLOW_LOGIN_FORM]),
  validators.resetPassword,
  helpers.verify,
  helpers.rateLimit({ window: 60, limit: 3 }),
  helpers.rateLimit({
    window: 300,
    limit: 5,
    keyFn: (req) => typeof req.body?.email === "string" ? `reset-acct:${req.body.email.trim().toLowerCase()}` : null,
  }),
  auth.resetPassword
);

router.post(
  "/new-password",
  locals.viewTemplate("partials/reset_password/new_password_form"),
  auth.featureAccess([!env.DISALLOW_LOGIN_FORM]),
  locals.newPassword,
  validators.newPassword,
  helpers.verify,
  helpers.rateLimit({ window: 60, limit: 5 }),
  auth.newPassword
);

router.post(
  "/verify",
  helpers.rateLimit({ window: 60, limit: 10 }),
  validators.verifyAccount,
  helpers.verify,
  auth.verifyConfirm
);

router.post(
  "/verify-email",
  helpers.rateLimit({ window: 60, limit: 10 }),
  validators.verifyChangeEmail,
  helpers.verify,
  auth.changeEmailConfirm
);

module.exports = router;
