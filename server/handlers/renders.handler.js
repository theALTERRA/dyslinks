const query = require("../queries");
const utils = require("../utils");
const knex = require("../knex");
const env = require("../env");

const NUMERIC_ID_REGEX = /^\d+$/;

function getQueryUUID(req) {
  return typeof req.query.id === "string" && utils.UUID_REGEX.test(req.query.id) ? req.query.id : null;
}

function getQueryNumericId(req) {
  return typeof req.query.id === "string" && NUMERIC_ID_REGEX.test(req.query.id) ? parseInt(req.query.id, 10) : null;
}

/** 
*
* PAGES
*
**/

async function homepage(req, res) {
  if (env.DISALLOW_ANONYMOUS_LINKS && !req.user) {
    res.redirect("/login");
    return;
  }
  res.render("homepage", {
    title: "Free modern URL shortener",
  });
}

async function login(req, res) {
  if (req.user) {
    res.redirect("/");
    return;
  }
  
  res.render("login", {
    title: "Log in"
  });
}

async function signup(req, res) {
  if (req.user) {
    res.redirect("/");
    return;
  }
  if (env.DISALLOW_REGISTRATION) {
    res.redirect("/login");
    return;
  }

  res.render("signup", {
    title: "Sign up"
  });
}

async function logout(req, res) {
  if (!req.user) {
    utils.deleteCurrentToken(res);
    res.redirect("/login");
    return;
  }
  res.render("logout", {
    title: "Log out",
    logged_out: false,
  });
}

async function createAdmin(req, res) {
  const isThereAUser = await query.user.findAny();
  if (isThereAUser) {
    res.redirect("/login");
    return;
  }
  res.render("create_admin", {
    title: "Create admin account"
  });
}

function notFound(req, res) {
  res.status(404).render("404", {
    title: "404 - Not found"
  });
}

function settings(req, res) {
  res.render("settings", {
    title: "Settings"
  });
}

function admin(req, res) {
  res.render("admin", {
    title: "Admin"
  });
}

function stats(req, res) {
  const uuid = getQueryUUID(req);
  res.render("stats", {
    title: "Stats",
    ...(!uuid && { error: "ID is invalid." }),
  });
}

async function banned(req, res) {
  res.render("banned", {
    title: "Banned link",
  });
}

async function report(req, res) {
  if (!env.REPORT_EMAIL) {
    res.redirect("/");
    return;
  }
  res.render("report", {
    title: "Report abuse",
  });
}

async function resetPassword(req, res) {
  res.render("reset_password", {
    title: "Reset password",
  });
}

async function resetPasswordSetNewPassword(req, res) {
  const reset_password_token = req.params.resetPasswordToken;
  
  if (reset_password_token) {
    const user = await query.user.find(
      {
        reset_password_token,
        reset_password_expires: [">", utils.dateToUTC(new Date())],
        banned: false,
      }
    );
    if (user) {
      res.locals.token_verified = true;
    }
  }

  
  res.render("reset_password_set_new_password", {
    title: "Reset password",
    ...(res.locals.token_verified && { reset_password_token }),
  });
}

async function verifyChangeEmail(req, res) {
  const changeEmailToken = req.params.changeEmailToken;
  let token_pending = false;
  let new_email = null;

  if (changeEmailToken) {
    const user = await query.user.find({
      change_email_token: changeEmailToken,
      change_email_expires: [">", utils.dateToUTC(new Date())],
      banned: false,
    });
    if (user && user.change_email_address) {
      token_pending = true;
      new_email = user.change_email_address;
    }
  }

  res.render("verify_change_email", {
    title: "Verifying email",
    ...(token_pending && { token_pending, change_email_token: changeEmailToken, new_email }),
  });
}

async function verify(req, res) {
  const verificationToken = req.params.verificationToken;
  let token_pending = false;

  if (verificationToken) {
    const user = await query.user.find({
      verification_token: verificationToken,
      verification_expires: [">", utils.dateToUTC(new Date())],
      banned: false,
    });
    if (user) {
      token_pending = true;
    }
  }

  res.render("verify", {
    title: "Verify",
    ...(token_pending && { token_pending, verification_token: verificationToken }),
  });
}

async function terms(req, res) {
  res.render("terms", {
    title: "Terms of Service",
  });
}

/**
*
* PARTIALS
*
**/

async function confirmLinkDelete(req, res) {
  const uuid = getQueryUUID(req);
  const link = uuid
    ? await query.link.find({
        uuid,
        ...(!req.user.admin && { user_id: req.user.id, banned: false })
      })
    : null;
  if (!link) {
    return res.render("partials/links/dialog/message", {
      layout: false,
      message: "Could not find the link."
    });
  }
  res.render("partials/links/dialog/delete", {
    layout: false,
    link: utils.getShortURL(link.address, link.domain).link,
    id: link.uuid
  });
}

async function confirmLinksDelete(req, res) {
  const body = req.body || {};
  const all = body.all === true || body.all === "true" || body.all === "1" || body.all === "on";
  const domain = typeof body.domain === "string" ? body.domain.trim() : "";
  const search = typeof body.search === "string" ? body.search.trim() : "";

  const rawIds = Array.isArray(body.ids)
    ? body.ids
    : (typeof body.ids === "string" && body.ids.trim() ? [body.ids.trim()] : []);
  const ids = [...new Set(rawIds.filter(id => typeof id === "string" && utils.UUID_REGEX.test(id.trim())).map(id => id.trim()))].slice(0, 500);

  if (!all && ids.length === 0) {
    return res.render("partials/links/dialog/message", {
      layout: false,
      message: "No links selected to delete."
    });
  }

  const match = {
    user_id: req.user.id,
    ...(!req.user.admin && { banned: false }),
  };
  const params = all ? { domain, search } : { uuids: ids };
  const count = await query.link.total(match, params);

  if (!count) {
    return res.render("partials/links/dialog/message", {
      layout: false,
      message: "Could not find any matching links to delete."
    });
  }

  res.render("partials/links/dialog/bulk_delete", {
    layout: false,
    count,
    count_formatted: count.toLocaleString("en-US"),
    is_plural: count !== 1,
    all,
    ids,
    domain,
    search,
  });
}

async function confirmLinkBan(req, res) {
  const uuid = getQueryUUID(req);
  const link = uuid
    ? await query.link.find({
        uuid,
        ...(!req.user.admin && { user_id: req.user.id })
      })
    : null;
  if (!link) {
    return res.render("partials/links/dialog/message", {
      message: "Could not find the link."
    });
  }
  res.render("partials/links/dialog/ban", {
    link: utils.getShortURL(link.address, link.domain).link,
    id: link.uuid
  });
}

async function confirmUserDelete(req, res) {
  const id = getQueryNumericId(req);
  const user = id !== null ? await query.user.find({ id }) : null;
  if (!user) {
    return res.render("partials/admin/dialog/message", {
      layout: false,
      message: "Could not find the user."
    });
  }
  res.render("partials/admin/dialog/delete_user", {
    layout: false,
    email: user.email,
    id: user.id
  });
}

async function confirmUserBan(req, res) {
  const id = getQueryNumericId(req);
  const user = id !== null ? await query.user.find({ id }) : null;
  if (!user) {
    return res.render("partials/admin/dialog/message", {
      layout: false,
      message: "Could not find the user."
    });
  }
  res.render("partials/admin/dialog/ban_user", {
    layout: false,
    email: user.email,
    id: user.id
  });
}

async function createUser(req, res) {
  res.render("partials/admin/dialog/create_user", {
    layout: false,
  });
}

async function addDomainAdmin(req, res) {
  res.render("partials/admin/dialog/add_domain", {
    layout: false,
  });
}

async function addDomainForm(req, res) {
  res.render("partials/settings/domain/add_form");
}

async function editDomain(req, res) {
  const uuid = getQueryUUID(req);
  const domain = uuid
    ? await query.domain.find({
        uuid,
        user_id: req.user.id
      })
    : null;
  if (!domain) {
    return res.render("partials/settings/domain/edit", {
      error: "Could not find the domain."
    });
  }
  if (domain.banned && !req.user.admin) {
    return res.render("partials/settings/domain/edit", {
      error: "Banned domains cannot be edited."
    });
  }
  res.render("partials/settings/domain/edit", {
    id: domain.uuid,
    address: domain.address,
    homepage_input: domain.homepage || "",
  });
}

async function editDomainAdmin(req, res) {
  const id = getQueryNumericId(req);
  const domain = id !== null ? await query.domain.find({ id }) : null;
  if (!domain) {
    return res.render("partials/admin/dialog/message", {
      layout: false,
      message: "Could not find the domain."
    });
  }
  res.render("partials/admin/dialog/edit_domain", {
    id: domain.id,
    address: domain.address,
    homepage_input: domain.homepage || "",
  });
}

async function confirmApiKeyDelete(req, res) {
  res.render("partials/settings/apikey_delete", {
    user: utils.sanitize.user_view(req.user),
  });
}

async function confirmDomainDelete(req, res) {
  const uuid = getQueryUUID(req);
  const domain = uuid
    ? await query.domain.find({
        uuid,
        user_id: req.user.id
      })
    : null;
  if (!domain) {
    return res.render("partials/settings/domain/delete", {
      error: "Could not find the domain."
    });
  }
  res.render("partials/settings/domain/delete", {
    ...utils.sanitize.domain(domain)
  });
}

async function confirmDomainBan(req, res) {
  const id = getQueryNumericId(req);
  const domain = id !== null ? await query.domain.find({ id }) : null;
  if (!domain) {
    return res.render("partials/admin/dialog/message", {
      layout: false,
      message: "Could not find the domain."
    });
  }
  const hasUser = !!domain.user_id;
  const hasLink = Boolean(await knex("links").select(1).where("domain_id", domain.id).first());
  res.render("partials/admin/dialog/ban_domain", {
    id: domain.id,
    address: domain.address,
    hasUser,
    hasLink,
  });
}

async function confirmDomainDeleteAdmin(req, res) {
  const id = getQueryNumericId(req);
  const domain = id !== null ? await query.domain.find({ id }) : null;
  if (!domain) {
    return res.render("partials/admin/dialog/message", {
      layout: false,
      message: "Could not find the domain."
    });
  }
  const hasLink = Boolean(await knex("links").select(1).where("domain_id", domain.id).first());
  res.render("partials/admin/dialog/delete_domain", {
    id: domain.id,
    address: domain.address,
    hasLink,
    banned: !!domain.banned,
  });
}

async function getReportEmail(req, res) {
  if (!env.REPORT_EMAIL) {
    throw new utils.CustomError("No report email is available.", 400);
  }
  res.render("partials/report/email", {
    report_email_address: env.REPORT_EMAIL.replace("@", "[at]")
  });
}

async function getSupportEmail(req, res) {
  if (!env.CONTACT_EMAIL) {
    throw new utils.CustomError("No support email is available.", 400);
  }
  res.render("partials/support_email", {
    email: env.CONTACT_EMAIL,
  });
}

async function linkEdit(req, res) {
  const link = utils.UUID_REGEX.test(req.params.id)
    ? await query.link.find({
        uuid: req.params.id,
        ...(!req.user.admin && { user_id: req.user.id })
      })
    : null;
  res.render("partials/links/edit", {
    ...(link && utils.sanitize.link_html(link)),
    domain: link?.domain || env.DEFAULT_DOMAIN,
  });
}

async function linkEditAdmin(req, res) {
  const link = utils.UUID_REGEX.test(req.params.id)
    ? await query.link.find({
        uuid: req.params.id,
      })
    : null;
  if (link && link.user_id) {
    const owner = await query.user.find({ id: link.user_id });
    if (owner) {
      link.email = owner.email;
    }
  }
  res.render("partials/admin/links/edit", {
    ...(link && utils.sanitize.link_admin(link)),
    domain: link?.domain || env.DEFAULT_DOMAIN,
  });
}

module.exports = {
  addDomainAdmin,
  addDomainForm,
  admin,
  banned,
  confirmApiKeyDelete,
  confirmDomainBan,
  confirmDomainDelete,
  confirmDomainDeleteAdmin,
  confirmLinkBan,
  confirmLinkDelete,
  confirmLinksDelete,
  confirmUserBan,
  confirmUserDelete,
  createAdmin,
  createUser,
  editDomain,
  editDomainAdmin,
  getReportEmail,
  getSupportEmail,
  homepage,
  linkEdit,
  linkEditAdmin,
  login,
  logout,
  notFound,
  report,
  resetPassword,
  resetPasswordSetNewPassword,
  settings,
  signup,
  stats,
  terms,
  verifyChangeEmail,
  verify,
}
