const { Router } = require("express");

const validators = require("../handlers/validators.handler");
const helpers = require("../handlers/helpers.handler");
const locals = require("../handlers/locals.handler");
const user = require("../handlers/users.handler");
const auth = require("../handlers/auth.handler");

const router = Router();

router.get(
  "/",
  auth.apikey,
  auth.jwt,
  user.get
);

function userSettingsForHTML(req, res, next) {
  if (req.isHTML) {
    return locals.userSettings(req, res, next);
  }
  return next();
}

const defaultDomainMiddleware = [
  locals.viewTemplate("partials/settings/domain/default_domain"),
  auth.apikey,
  auth.jwt,
  userSettingsForHTML,
  validators.setDefaultDomain,
  helpers.verify,
  user.setDefaultDomain,
];

router
  .route("/default-domain")
  .post(...defaultDomainMiddleware)
  .patch(...defaultDomainMiddleware);

router.get(
  "/admin",
  locals.viewTemplate("partials/admin/users/table"),
  auth.apikey,
  auth.jwt,
  auth.admin,
  helpers.parseQuery,
  locals.adminTable,
  user.getAdmin
);

router.post(
  "/admin",
  locals.viewTemplate("partials/admin/dialog/create_user"),
  auth.apikey,
  auth.jwt,
  auth.admin,
  validators.createUser,
  helpers.verify,
  user.create
);

router.post(
  "/delete",
  locals.viewTemplate("partials/settings/delete_account"),
  auth.apikey,
  auth.jwt,
  locals.userBasic,
  helpers.rateLimit({ window: 60, limit: 5 }),
  validators.deleteUser,
  helpers.verify,
  user.remove
);

router.delete(
  "/admin/:id",
  locals.viewTemplate("partials/admin/dialog/delete_user"),
  auth.apikey,
  auth.jwt,
  auth.admin,
  validators.deleteUserByAdmin,
  helpers.verify,
  user.removeByAdmin
);

router.post(
  "/admin/ban/:id",
  locals.viewTemplate("partials/admin/dialog/ban_user"),
  auth.apikey,
  auth.jwt,
  auth.admin,
  validators.banUser,
  helpers.verify,
  user.ban
);

module.exports = router;
