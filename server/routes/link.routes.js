const { Router } = require("express");
const cors = require("cors");

const validators = require("../handlers/validators.handler");
const helpers = require("../handlers/helpers.handler");
const locals = require("../handlers/locals.handler");
const link = require("../handlers/links.handler");
const auth = require("../handlers/auth.handler");
const env = require("../env");

const router = Router();

router.get(
  "/",
  locals.viewTemplate("partials/links/table"),
  auth.apikey,
  auth.jwt,
  helpers.parseQuery,
  link.get
);

router.get(
  "/admin",
  locals.viewTemplate("partials/admin/links/table"),
  auth.apikey,
  auth.jwt,
  auth.admin,
  helpers.parseQuery,
  locals.adminTable,
  link.getAdmin
);

router.get(
  "/check-slug",
  auth.apikey,
  auth.jwt,
  helpers.rateLimit({ window: 60, limit: 120 }),
  link.checkSlug
);

router.options("/", cors());

router.post(
  "/",
  cors(),
  locals.viewTemplate("partials/shortener"),
  auth.apikey,
  env.DISALLOW_ANONYMOUS_LINKS ? auth.jwt : auth.jwtLoose,
  helpers.rateLimit({ window: 60, limit: 20, user: 60 }),
  locals.createLink,
  validators.createLink,
  helpers.verify,
  link.create
);

router.patch(
  "/:id",
  locals.viewTemplate("partials/links/edit"),
  auth.apikey,
  auth.jwt,
  helpers.rateLimit({ window: 60, limit: 60 }),
  locals.editLink,
  validators.editLink,
  helpers.verify,
  link.edit
);

router.patch(
  "/admin/:id",
  locals.viewTemplate("partials/admin/links/edit"),
  auth.apikey,
  auth.jwt,
  auth.admin,
  locals.editLink,
  validators.editLink,
  helpers.verify,
  link.editAdmin
);

router.post(
  "/bulk-delete",
  locals.viewTemplate("partials/links/dialog/bulk_delete"),
  auth.apikey,
  auth.jwt,
  helpers.rateLimit({ window: 60, limit: 30 }),
  validators.bulkDeleteLinks,
  helpers.verify,
  link.bulkRemove
);

router.delete(
  "/:id",
  locals.viewTemplate("partials/links/dialog/delete"),
  auth.apikey,
  auth.jwt,
  validators.deleteLink,
  helpers.verify,
  link.remove
);

router.post(
  "/admin/ban/:id",
  locals.viewTemplate("partials/links/dialog/ban"),
  auth.apikey,
  auth.jwt,
  auth.admin,
  validators.banLink,
  helpers.verify,
  link.ban
);

router.get(
  "/:id/stats",
  locals.viewTemplate("partials/stats"),
  auth.apikey,
  auth.jwt,
  helpers.rateLimit({ window: 60, limit: 30 }),
  validators.getStats,
  helpers.verify,
  link.stats
);

router.post(
  "/:id/protected",
  locals.viewTemplate("partials/protected/form"),
  locals.protected,
  helpers.rateLimit({ window: 60, limit: 10, key: "protected-link" }),
  validators.redirectProtected,
  helpers.verify,
  link.redirectProtected
);

router.post(
  "/report",
  locals.viewTemplate("partials/report/form"),
  auth.featureAccess([env.MAIL_ENABLED, env.REPORT_EMAIL]),
  helpers.rateLimit({ window: 60, limit: 5 }),
  validators.reportLink,
  helpers.verify,
  link.report
);


module.exports = router;
