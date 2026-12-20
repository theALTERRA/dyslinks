const { differenceInDays, addMinutes } = require("date-fns");
const { nanoid } = require("nanoid");
const passport = require("passport");
const { randomUUID } = require("node:crypto");
const bcrypt = require("bcryptjs");
const JWT = require("jsonwebtoken");

const { ROLES } = require("../consts");
const passportConfig = require("../passport");
const query = require("../queries");
const utils = require("../utils");
const redis = require("../redis");
const knex = require("../knex");
const mail = require("../mail");
const env = require("../env");

const CustomError = utils.CustomError;

function authenticate(type, error, isStrict, redirect) {
  return async function auth(req, res, next) {
    if (req.user) return next();

    if (type === "oidc") {
      const ready = await passportConfig.ensureOidcReady();
      if (!ready) {
        if (req.session) {
          req.session = null;
        }
        return next(new CustomError("OIDC authentication is unavailable.", 503));
      }
    }

    passport.authenticate(type, (err, user, info) => {
      if (type === "oidc" && (err || info instanceof Error || !user)) {
        if (req.session) {
          req.session = null;
        }
        if (err) {
          console.error("OIDC authentication error:", err);
        }
        if (err || info instanceof Error) {
          return next(new CustomError("OIDC authentication failed.", 401));
        }
        const message =
          (info && typeof info === "object" && typeof info.message === "string" && info.message) ||
          "OIDC authentication failed.";
        return next(new CustomError(message, 401));
      }

      if (err) return next(err);

      if (
        req.isHTML &&
        redirect &&
        ((!user && isStrict) ||
        (user && isStrict && !user.verified) ||
        (user && user.banned))
      ) {
        if (user && user.banned) {
          utils.deleteCurrentToken(res);
        }
        if (redirect === "page") {
          res.redirect("/logout");
          return;
        }
        if (redirect === "header") {
          res.setHeader("HX-Redirect", "/logout");
          res.send("NOT_AUTHENTICATED");
          return;
        }
      }
      
      if (!user && type === "localapikey" && req.headers["x-api-key"] !== undefined) {
        return next(new CustomError(error, 401));
      }

      if (!user && isStrict) {
        return next(new CustomError(error, 401));
      }

      if (user && user.banned) {
        return next(new CustomError("You're banned from using this website.", 403));
      }

      if (user && (isStrict || type === "localapikey") && !user.verified) {
        return next(new CustomError("Your email address is not verified. " +
          "Sign up to get the verification link again.", 400));
      }

      if (user && user.verified) {
        res.locals.isAdmin = utils.isAdmin(user);
        req.user = {
          ...user,
          admin: utils.isAdmin(user)
        };

        // renew token if it's been at least one day since the token has been created
        // only do it for html page requests not api requests
        if (info?.exp && req.isHTML && redirect === "page") {
          const diff = Math.abs(differenceInDays(new Date(info.exp * 1000), new Date()));
          if (diff < 6) {
            const token = utils.signToken(user);
            utils.deleteCurrentToken(res);
            utils.setToken(res, token);
          }
        }
      }
      return next();
    })(req, res, next);
  }
}

const local = authenticate("local", "Login credentials are wrong.", true, null);
const jwt = authenticate("jwt", "Unauthorized.", true, "header");
const jwtPage = authenticate("jwt", "Unauthorized.", true, "page");
const jwtLoose = authenticate("jwt", "Unauthorized.", false, "header");
const jwtLoosePage = authenticate("jwt", "Unauthorized.", false, "page");
const apikey = authenticate("localapikey", "API key is not correct.", false, null);
const oidc = authenticate("oidc", "Unauthorized", true, "page");

async function attachHeaderUser(req, res) {
  if (req.user) {
    res.locals.user = utils.sanitize.user_view(req.user);
    res.locals.isAdmin = utils.isAdmin(req.user);
    return;
  }
  if (!req.cookies?.token) return;
  await new Promise((resolve) => {
    passport.authenticate("jwt", (err, user) => {
      if (!err && user && user.banned) {
        utils.deleteCurrentToken(res);
      } else if (!err && user && user.verified) {
        req.user = { ...user, admin: utils.isAdmin(user) };
        res.locals.user = utils.sanitize.user_view(req.user);
        res.locals.isAdmin = req.user.admin;
      }
      resolve();
    })(req, res, () => resolve());
  });
}

async function jwtLooseHeader(req, res, next) {
  await attachHeaderUser(req, res);
  next();
}

function admin(req, res, next) {
  if (req.user.admin) return next();
  throw new CustomError("Forbidden.", 403);
}

function customDomainAccess(req, res, next) {
  if (!env.DISALLOW_CUSTOM_DOMAINS || req.user?.admin) {
    return next();
  }
  return next(new CustomError("Custom domains are disabled for non-admin users.", 403));
}

async function signup(req, res) {
  const email = String(req.body.email).trim().toLowerCase();

  if (!env.MAIL_ENABLED) {
    const salt = await bcrypt.genSalt(12);
    const password = await bcrypt.hash(req.body.password, salt);
    let user;
    try {
      user = await query.user.create({
        email,
        password,
        verified: true,
      });
    } catch (err) {
      if (utils.isUniqueConstraintError(err)) {
        const error = "You can't use this email address.";
        res.locals.errors = { email: error };
        throw new CustomError(error, 400);
      }
      throw err;
    }

    const token = utils.signToken(user);

    if (req.isHTML) {
      utils.setToken(res, token);
      res.setHeader("HX-Trigger-After-Swap", "redirectToHomepage");
      res.render("partials/auth/welcome");
      return;
    }

    return res.status(201).send({ token });
  }

  if (req.suppressSignupEmail) {
    await bcrypt.compare(req.body.password, utils.DUMMY_BCRYPT_HASH);
    if (req.isHTML) {
      res.render("partials/auth/verify");
      return;
    }
    return res.status(201).send({ message: "A verification email has been sent." });
  }

  let user;
  if (req.existingUnverifiedUser) {
    // Equalize password-work timing and never overwrite password for an existing unverified account
    await bcrypt.compare(req.body.password, utils.DUMMY_BCRYPT_HASH);
    user = await query.user.update(
      { id: req.existingUnverifiedUser.id },
      {
        verification_token: randomUUID(),
        verification_expires: utils.dateToUTC(addMinutes(new Date(), 60)),
      }
    );
  } else {
    const salt = await bcrypt.genSalt(12);
    const password = await bcrypt.hash(req.body.password, salt);
    try {
      user = await query.user.add({ email, password });
    } catch (err) {
      if (utils.isUniqueConstraintError(err)) {
        if (req.isHTML) {
          res.render("partials/auth/verify");
          return;
        }
        return res.status(201).send({ message: "A verification email has been sent." });
      }
      throw err;
    }
  }
  
  if (user) {
    mail.verification(user).catch((error) => {
      console.error("Send verification email error:\n", error);
    });
  }

  if (req.isHTML) {
    res.render("partials/auth/verify");
    return;
  }
  
  return res.status(201).send({ message: "A verification email has been sent." });
}

async function createAdminUser(req, res) {
  if (env.ADMIN_BOOTSTRAP_SECRET) {
    const provided =
      typeof req.body.bootstrap_secret === "string" && req.body.bootstrap_secret.length > 0
        ? req.body.bootstrap_secret
        : typeof req.headers["x-bootstrap-secret"] === "string"
          ? req.headers["x-bootstrap-secret"]
          : "";
    if (!utils.timingSafeStringEqual(provided, env.ADMIN_BOOTSTRAP_SECRET)) {
      const error = "Invalid bootstrap secret.";
      res.locals.errors = { bootstrap_secret: error };
      throw new CustomError(error, 403);
    }
  }

  const isThereAUser = await query.user.findAny();
  if (isThereAUser) {
    throw new CustomError("Can not create the admin user because a user already exists.", 400);
  }
  
  const salt = await bcrypt.genSalt(12);
  const password = await bcrypt.hash(req.body.password, salt);
  const email = String(req.body.email).trim().toLowerCase();

  let user;
  try {
    user = await knex.transaction(
      async (trx) => {
        const existing = await trx("users").select("id").first();
        if (existing) {
          throw new CustomError("Can not create the admin user because a user already exists.", 400);
        }

        const [inserted] = await trx("users").insert({
          email,
          password,
          role: ROLES.ADMIN,
          verified: true,
        }, "*");

        if (typeof inserted === "number") {
          return trx("users").where("id", inserted).first();
        }
        return inserted;
      },
      !knex.isSQLite ? { isolationLevel: "serializable" } : undefined
    );
  } catch (err) {
    if (
      err?.code === "40001" ||
      err?.code === "ER_LOCK_DEADLOCK" ||
      err?.sqlState === "40001" ||
      utils.isUniqueConstraintError(err)
    ) {
      throw new CustomError("Can not create the admin user because a user already exists.", 400);
    }
    throw err;
  }

  if (env.REDIS_ENABLED) {
    await redis.safeDel("any-user");
  }

  const token = utils.signToken(user);

  if (req.isHTML) {
    utils.setToken(res, token);
    res.setHeader("HX-Trigger-After-Swap", "redirectToHomepage");
    res.render("partials/auth/welcome");
    return;
  }
  
  return res.status(201).send({ token });
}

function login(req, res) {
  if (req.session) {
    req.session = null;
  }

  const token = utils.signToken(req.user);

  if (req.isHTML) {
    utils.setToken(res, token);
    res.setHeader("HX-Trigger-After-Swap", "redirectToHomepage");
    res.render("partials/auth/welcome");
    return;
  }
  
  return res.status(200).send({ token });
}

function loginOidc(req, res) {
  if (req.session) {
    req.session = null;
  }

  const token = utils.signToken(req.user);
  utils.deleteCurrentToken(res);
  utils.setToken(res, token);
  return res.redirect("/");
}

async function logout(req, res) {
  const token = req.cookies?.token;
  if (token) {
    try {
      const payload = JWT.verify(token, env.JWT_SECRET, { algorithms: ["HS256"] });
      if (typeof payload?.sub === "number") {
        await query.user.update(
          { id: payload.sub, token_version: payload.ver ?? 0 },
          {},
          { increments: ["token_version"] }
        );
      }
    } catch {
      // ignore invalid/expired token on logout
    }
  }
  if (req.session) {
    req.session = null;
  }
  utils.deleteCurrentToken(res);

  if (req.isHTML) {
    if (req.headers["hx-request"]) {
      res.setHeader("HX-Redirect", "/");
      return res.status(200).send("");
    }
    return res.render("logout", {
      layout: "layout",
      title: "Logging out...",
      logged_out: true,
    });
  }

  return res.status(200).send({ message: "Logged out." });
}

function hasDifferentSessionCookie(req, userId) {
  const existingToken = req.cookies?.token;
  if (!existingToken) return false;
  try {
    const payload = JWT.verify(existingToken, env.JWT_SECRET, { algorithms: ["HS256"] });
    return typeof payload?.sub === "number" && payload.sub !== userId;
  } catch {
    return false;
  }
}

function hasMatchingPreIncrementSessionCookie(req, userId, preIncrementTokenVersion) {
  const existingToken = req.cookies?.token;
  if (!existingToken) return false;
  try {
    const payload = JWT.verify(existingToken, env.JWT_SECRET, { algorithms: ["HS256"] });
    return (
      typeof payload?.sub === "number" &&
      payload.sub === userId &&
      (payload.ver ?? 0) === preIncrementTokenVersion
    );
  } catch {
    return false;
  }
}

async function verifyConfirm(req, res) {
  const verificationToken = req.body.verification_token;

  const user = await query.user.update(
    {
      verification_token: verificationToken,
      verification_expires: [">", utils.dateToUTC(new Date())],
      banned: false,
    },
    {
      verified: true,
      verification_token: null,
      verification_expires: null
    }
  );

  if (user && !hasDifferentSessionCookie(req, user.id)) {
    const token = utils.signToken(user);
    utils.deleteCurrentToken(res);
    utils.setToken(res, token);
    req.cookies.token = token;
    if (!req.user) {
      req.user = { ...user, admin: utils.isAdmin(user) };
    }
  }

  if (req.isHTML) {
    await attachHeaderUser(req, res);
    res.status(user ? 200 : 400).render("verify", {
      layout: "layout",
      title: "Verify",
      token_verified: !!user,
    });
    return;
  }

  if (!user) {
    throw new CustomError("Verification token is invalid or expired.", 400);
  }

  return res.status(200).send({ message: "Your account has been verified." });
}

async function changePassword(req, res) {
  const isMatch = await bcrypt.compare(req.body.currentpassword, req.user.password);
  if (!isMatch) {
    const message = "Current password is not correct.";
    res.locals.errors = { currentpassword: message };
    throw new CustomError(message, 401);
  }

  const salt = await bcrypt.genSalt(12);
  const newpassword = await bcrypt.hash(req.body.newpassword, salt);

  const user = await query.user.update(
    { id: req.user.id },
    {
      password: newpassword,
      reset_password_token: null,
      reset_password_expires: null,
      change_email_token: null,
      change_email_expires: null,
      change_email_address: null,
    },
    { increments: ["token_version"] }
  );
  
  if (!user) {
    throw new CustomError("Couldn't change the password. Try again later.");
  }

  const token = utils.signToken(user);
  utils.deleteCurrentToken(res);
  utils.setToken(res, token);

  if (req.isHTML) {
    res.setHeader("HX-Trigger-After-Swap", "resetChangePasswordForm");
    res.render("partials/settings/change_password", {
      success: "Password has been changed."
    });
    return;
  }
  
  return res
    .status(200)
    .send({ message: "Your password has been changed successfully." });
}

async function generateApiKey(req, res) {
  const rawApiKey = nanoid(40);
  const hashedApiKey = utils.hashApiKey(rawApiKey);

  const user = await query.user.update({ id: req.user.id }, { apikey: hashedApiKey });

  if (!user) {
    throw new CustomError("Couldn't generate API key. Please try again later.");
  }

  if (req.isHTML) {
    res.render("partials/settings/apikey", {
      user: { apikey: true },
      new_apikey: rawApiKey,
    });
    return;
  }

  return res.status(201).send({ apikey: rawApiKey });
}

async function revokeApiKey(req, res) {
  if (!req.user.apikey) {
    throw new CustomError("No active API key to revoke.", 400);
  }

  const user = await query.user.update({ id: req.user.id }, { apikey: null });

  if (!user) {
    throw new CustomError("Couldn't revoke API key. Please try again later.");
  }

  req.user.apikey = null;

  if (req.isHTML) {
    res.setHeader("HX-Reswap", "outerHTML");
    res.render("partials/settings/apikey_delete_success", {
      user: utils.sanitize.user_view(user),
    });
    return;
  }

  return res.status(200).send({ message: "API key revoked successfully." });
}

async function resetPassword(req, res) {
  const email = String(req.body.email).trim().toLowerCase();
  const user = await query.user.update(
    { email, banned: false },
    {
      reset_password_token: randomUUID(),
      reset_password_expires: utils.dateToUTC(addMinutes(new Date(), 30))
    }
  );

  if (user) {
    mail.resetPasswordToken(user).catch(error => {
      console.error("Send reset-password token email error:\n", error);
    });
  }

  if (req.isHTML) {
    res.render("partials/reset_password/request_form", {
      message: "If the email address exists, a reset password email will be sent to it."
    });
    return;
  }
  
  return res.status(200).send({
    message: "If email address exists, a reset password email has been sent."
  });
}

async function newPassword(req, res) {
  const { new_password, reset_password_token } = req.body;

  const salt = await bcrypt.genSalt(12);
  const password = await bcrypt.hash(new_password, salt);
  
  const user = await query.user.update(
    {
      reset_password_token,
      reset_password_expires: [">", utils.dateToUTC(new Date())],
      banned: false,
    },
    {
      reset_password_expires: null,
      reset_password_token: null,
      verification_token: null,
      verification_expires: null,
      change_email_token: null,
      change_email_expires: null,
      change_email_address: null,
      verified: true,
      apikey: null,
      password,
    },
    { increments: ["token_version"] }
  );

  if (!user) {
    throw new CustomError("Reset password token is invalid or expired.", 400);
  }

  if (req.isHTML) {
    res.render("partials/reset_password/new_password_success");
    return;
  }

  return res.status(200).send({ message: "Your password has been reset." });
}

async function changeEmailRequest(req, res) {
  const { email, password } = req.body;
  
  const isMatch = await bcrypt.compare(password, req.user.password);
  
  if (!isMatch) {
    const error = "Password is not correct.";
    res.locals.errors = { password: error };
    throw new CustomError(error, 401);
  }
  
  if (email === req.user.email) {
    const error = "Can't use this email address.";
    res.locals.errors = { email: error };
    throw new CustomError(error, 400);
  }
  
  const existingUser = await query.user.find({ email });
  
  if (!existingUser) {
    const updatedUser = await query.user.update(
      { id: req.user.id },
      {
        change_email_address: email,
        change_email_token: randomUUID(),
        change_email_expires: utils.dateToUTC(addMinutes(new Date(), 30))
      }
    );
    
    if (updatedUser) {
      mail.changeEmail(updatedUser).catch((error) => {
        console.error("Send change-email verification error:\n", error);
      });
    }
  }

  const message = "If the email address is available, a verification link has been sent to it.";
  
  if (req.isHTML) {
    res.setHeader("HX-Trigger-After-Swap", "resetChangeEmailForm");
    res.render("partials/settings/change_email", {
      success: message
    });
    return;
  }
  
  return res.status(200).send({ message });
}

async function changeEmailConfirm(req, res) {
  const changeEmailToken = req.body.change_email_token;
  const nowUTC = utils.dateToUTC(new Date());
  const foundUser = await query.user.find({
    change_email_token: changeEmailToken,
    change_email_expires: [">", nowUTC],
    banned: false,
  });

  let user = null;
  let sessionRefreshed = false;
  if (foundUser && foundUser.change_email_address) {
    const previousEmail = foundUser.email;
    const newEmail = foundUser.change_email_address;

    try {
      user = await query.user.update(
        {
          id: foundUser.id,
          change_email_token: changeEmailToken,
          change_email_expires: [">", nowUTC],
          banned: false,
        },
        {
          change_email_token: null,
          change_email_expires: null,
          change_email_address: null,
          reset_password_token: null,
          reset_password_expires: null,
          email: newEmail
        },
        { increments: ["token_version"] }
      );
    } catch (err) {
      if (!utils.isUniqueConstraintError(err)) {
        throw err;
      }
      user = null;
    }

    if (user) {
      if (env.MAIL_ENABLED) {
        mail.emailChangedNotice(previousEmail, newEmail).catch((err) => {
          console.error("Send email-changed notice error:", err?.message || err);
        });
      }
      const preIncrementVersion = (user.token_version ?? 0) - 1;
      if (hasMatchingPreIncrementSessionCookie(req, user.id, preIncrementVersion)) {
        const token = utils.signToken(user);
        utils.deleteCurrentToken(res);
        utils.setToken(res, token);
        req.cookies.token = token;
        req.user = { ...user, admin: utils.isAdmin(user) };
        sessionRefreshed = true;
      }
    }
  }

  if (req.isHTML) {
    await attachHeaderUser(req, res);
    res.status(user ? 200 : 400).render("verify_change_email", {
      layout: "layout",
      title: "Verifying email",
      token_verified: !!user,
      session_refreshed: sessionRefreshed,
    });
    return;
  }

  if (!user) {
    throw new CustomError("Verification token is invalid or expired.", 400);
  }

  return res.status(200).send({ message: "Your email address has been verified." });
}

function featureAccess(features, redirect) {
  return function(req, res, next) {
    for (let i = 0; i < features.length; ++i) {
      if (!features[i]) {
        if (redirect) {
          return res.redirect("/");
        } else {
          throw new CustomError("Request is not allowed.", 400);
        }
      } 
    }
    next();
  }
}

function featureAccessPage(features) {
  return featureAccess(features, true);
}

module.exports = {
  admin,
  apikey,
  attachHeaderUser,
  changeEmailConfirm,
  changeEmailRequest,
  changePassword,
  createAdminUser,
  customDomainAccess,
  featureAccess,
  featureAccessPage,
  generateApiKey,
  jwt,
  jwtLoose,
  jwtLooseHeader,
  jwtLoosePage,
  jwtPage,
  local,
  login,
  loginOidc,
  logout,
  newPassword,
  oidc,
  resetPassword,
  revokeApiKey,
  signup,
  verifyConfirm,
}
