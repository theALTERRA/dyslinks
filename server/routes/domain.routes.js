const { Router } = require("express");

const validators = require("../handlers/validators.handler");
const helpers = require("../handlers/helpers.handler");
const domains = require("../handlers/domains.handler");
const locals = require("../handlers/locals.handler");
const auth = require("../handlers/auth.handler");

const router = Router();

router.get(
  "/admin",
  locals.viewTemplate("partials/admin/domains/table"),
  auth.apikey,
  auth.jwt,
  auth.admin,
  helpers.parseQuery,
  locals.adminTable,
  domains.getAdmin
);

router.post(
  "/",
  locals.viewTemplate("partials/settings/domain/add_form"),
  auth.apikey,
  auth.jwt,
  auth.customDomainAccess,
  helpers.rateLimit({ window: 60, limit: 10 }),
  validators.addDomain,
  helpers.verify,
  domains.add
);

router.post(
  "/admin",
  locals.viewTemplate("partials/admin/dialog/add_domain"),
  auth.apikey,
  auth.jwt,
  auth.admin,
  validators.addDomainAdmin,
  helpers.verify,
  domains.addAdmin
);

router.patch(
  "/admin/:id",
  locals.viewTemplate("partials/admin/dialog/edit_domain"),
  auth.apikey,
  auth.jwt,
  auth.admin,
  locals.editDomainAdmin,
  validators.editDomainAdmin,
  helpers.verify,
  domains.editAdmin
);

router.patch(
  "/:id",
  locals.viewTemplate("partials/settings/domain/edit"),
  auth.apikey,
  auth.jwt,
  auth.customDomainAccess,
  helpers.rateLimit({ window: 60, limit: 20 }),
  locals.editDomain,
  validators.editDomain,
  helpers.verify,
  domains.edit
);

router.delete(
  "/:id",
  locals.viewTemplate("partials/settings/domain/delete"),
  auth.apikey,
  auth.jwt,
  auth.customDomainAccess,
  validators.removeDomain,
  helpers.verify,
  domains.remove
);

router.delete(
  "/admin/:id",
  locals.viewTemplate("partials/admin/dialog/delete_domain"),
  auth.apikey,
  auth.jwt,
  auth.admin,
  validators.removeDomainAdmin,
  helpers.verify,
  domains.removeAdmin
);

router.post(
  "/admin/ban/:id",
  locals.viewTemplate("partials/admin/dialog/ban_domain"),
  auth.apikey,
  auth.jwt,
  auth.admin,
  validators.banDomain,
  helpers.verify,
  domains.ban
);

router.post(
  "/admin/share/:id",
  auth.apikey,
  auth.jwt,
  auth.admin,
  validators.toggleShareDomain,
  helpers.verify,
  domains.toggleShare
);

module.exports = router;
