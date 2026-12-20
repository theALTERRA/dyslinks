const { Router } = require("express");

const helpers = require("../handlers/helpers.handler");
const renders = require("../handlers/renders.handler");
const locals = require("../handlers/locals.handler");
const auth = require("../handlers/auth.handler");
const env = require("../env");

const router = Router();

function noStore(req, res, next) {
  res.setHeader("Cache-Control", "no-store");
  next();
}

// pages
router.get(
  "/",
  noStore,
  auth.jwtLoosePage,
  helpers.adminSetup,
  locals.userHome,
  renders.homepage
);

router.get(
  "/login",
  auth.jwtLoosePage,
  helpers.adminSetup,
  renders.login
);

router.get(
  "/signup",
  auth.jwtLoosePage,
  helpers.adminSetup,
  renders.signup
);

router.get(
  "/login/oidc",
  noStore,
  locals.viewTemplate("login"),
  auth.featureAccess([env.OIDC_ENABLED]),
  auth.jwtLoosePage,
  helpers.adminSetup,
  (req, res, next) => {
    if (req.user) {
      return res.redirect("/");
    }
    return next();
  },
  auth.oidc,
  auth.loginOidc
);

router.get(
  "/logout",
  auth.jwtLooseHeader,
  locals.userBasic,
  renders.logout
);

router.get(
  "/create-admin",
  noStore,
  renders.createAdmin
);

router.get(
  "/404",
  auth.jwtLoosePage,
  locals.userBasic,
  renders.notFound
);

router.get(
  "/settings",
  noStore,
  auth.jwtPage,
  locals.userSettings,
  renders.settings
);

router.get(
  "/admin",
  noStore,
  auth.jwtPage,
  auth.admin,
  locals.userBasic,
  renders.admin
);

router.get(
  "/stats",
  noStore,
  auth.jwtPage,
  locals.userBasic,
  renders.stats
);

router.get(
  "/banned",
  auth.jwtLoosePage,
  locals.userBasic,
  renders.banned
);

router.get(
  "/report",
  auth.jwtLoosePage,
  locals.userBasic,
  renders.report
);

router.get(
  "/reset-password",
  auth.featureAccessPage([env.MAIL_ENABLED, !env.DISALLOW_LOGIN_FORM]),
  auth.jwtLoosePage,
  locals.userBasic,
  renders.resetPassword
);

router.get(
  "/reset-password/:resetPasswordToken",
  noStore,
  auth.featureAccessPage([!env.DISALLOW_LOGIN_FORM]),
  auth.jwtLoosePage,
  locals.userBasic,
  renders.resetPasswordSetNewPassword
);

router.get(
  "/verify-email/:changeEmailToken",
  noStore,
  auth.jwtLoosePage,
  locals.userBasic,
  renders.verifyChangeEmail
);

router.get(
  "/verify/:verificationToken",
  noStore,
  auth.jwtLoosePage,
  locals.userBasic,
  renders.verify
);

router.get(
  "/terms",
  auth.jwtLoosePage,
  locals.userBasic,
  renders.terms
);

// partial renders
router.get(
  "/confirm-link-delete",
  noStore,
  locals.noLayout,
  locals.viewTemplate("partials/dialog_message"),
  auth.jwt,
  renders.confirmLinkDelete
);

router.post(
  "/confirm-links-delete",
  noStore,
  helpers.verifyOrigin,
  locals.noLayout,
  locals.viewTemplate("partials/dialog_message"),
  auth.jwt,
  renders.confirmLinksDelete
);

router.get(
  "/confirm-link-ban",
  noStore,
  locals.noLayout,
  locals.viewTemplate("partials/dialog_message"),
  auth.jwt,
  auth.admin,
  renders.confirmLinkBan
);

router.get(
  "/confirm-user-delete",
  noStore,
  locals.noLayout,
  locals.viewTemplate("partials/dialog_message"),
  auth.jwt,
  auth.admin,
  renders.confirmUserDelete
);

router.get(
  "/confirm-user-ban",
  noStore,
  locals.noLayout,
  locals.viewTemplate("partials/dialog_message"),
  auth.jwt,
  auth.admin,
  renders.confirmUserBan
);

router.get(
  "/create-user",
  noStore,
  locals.noLayout,
  locals.viewTemplate("partials/dialog_message"),
  auth.jwt,
  auth.admin,
  renders.createUser
);

router.get(
  "/add-domain",
  noStore,
  locals.noLayout,
  locals.viewTemplate("partials/dialog_message"),
  auth.jwt,
  auth.admin,
  renders.addDomainAdmin
);


router.get(
  "/confirm-domain-ban",
  noStore,
  locals.noLayout,
  locals.viewTemplate("partials/dialog_message"),
  auth.jwt,
  auth.admin,
  renders.confirmDomainBan
);


router.get(
  "/confirm-domain-delete-admin",
  noStore,
  locals.noLayout,
  locals.viewTemplate("partials/dialog_message"),
  auth.jwt,
  auth.admin,
  renders.confirmDomainDeleteAdmin
);

router.get(
  "/edit-domain-admin",
  noStore,
  locals.noLayout,
  locals.viewTemplate("partials/dialog_message"),
  auth.jwt,
  auth.admin,
  renders.editDomainAdmin
);

router.get(
  "/link/edit/:id",
  noStore,
  locals.noLayout,
  auth.jwt,
  renders.linkEdit
);

router.get(
  "/admin/link/edit/:id",
  noStore,
  locals.noLayout,
  auth.jwt,
  auth.admin,
  renders.linkEditAdmin
);

router.get(
  "/add-domain-form",
  noStore,
  locals.noLayout,
  auth.jwt,
  auth.customDomainAccess,
  renders.addDomainForm
);

router.get(
  "/edit-domain",
  noStore,
  locals.noLayout,
  locals.viewTemplate("partials/settings/domain/edit"),
  auth.jwt,
  auth.customDomainAccess,
  renders.editDomain
);

router.get(
  "/confirm-domain-delete",
  noStore,
  locals.noLayout,
  locals.viewTemplate("partials/settings/domain/delete"),
  auth.jwt,
  auth.customDomainAccess,
  renders.confirmDomainDelete
);

router.get(
  "/confirm-apikey-delete",
  noStore,
  locals.noLayout,
  locals.viewTemplate("partials/settings/apikey_delete"),
  auth.jwt,
  renders.confirmApiKeyDelete
);

router.get(
  "/get-report-email",
  locals.noLayout,
  locals.viewTemplate("partials/report/email"),
  helpers.rateLimit({ window: 60, limit: 10 }),
  renders.getReportEmail
);

router.get(
  "/get-support-email",
  locals.noLayout,
  locals.viewTemplate("partials/support_email"),
  helpers.rateLimit({ window: 60, limit: 10 }),
  renders.getSupportEmail
);

module.exports = router;
