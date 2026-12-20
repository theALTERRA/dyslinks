const p = require("../../package.json");

const authSecurity = [{ APIKeyAuth: [] }, { CookieAuth: [] }];

const paginationParameters = [
  {
    name: "limit",
    in: "query",
    description: "Maximum number of items to return (clamped between 1 and 50).",
    required: false,
    style: "form",
    explode: true,
    schema: {
      type: "integer",
      minimum: 1,
      maximum: 50,
      default: 10,
      example: 10
    }
  },
  {
    name: "skip",
    in: "query",
    description: "Number of items to skip (clamped between 0 and 1,000,000).",
    required: false,
    style: "form",
    explode: true,
    schema: {
      type: "integer",
      minimum: 0,
      maximum: 1000000,
      default: 0,
      example: 0
    }
  }
];

const uuidIdParam = {
  name: "id",
  in: "path",
  required: true,
  style: "simple",
  explode: false,
  schema: {
    type: "string",
    format: "uuid"
  }
};

const numericIdParam = {
  name: "id",
  in: "path",
  required: true,
  style: "simple",
  explode: false,
  schema: {
    type: "integer"
  }
};

module.exports = {
  openapi: "3.0.0",
  info: {
    title: "Dyslinks",
    description: "API reference for [Dyslinks](https://github.com/theALTERRA/dyslinks).\n",
    version: p.version
  },
  servers: [
    {
      url: "/api/v2"
    }
  ],
  tags: [
    {
      name: "health"
    },
    {
      name: "auth"
    },
    {
      name: "links"
    },
    {
      name: "domains"
    },
    {
      name: "users"
    },
    {
      name: "admin"
    }
  ],
  paths: {
    "/health": {
      get: {
        tags: ["health"],
        summary: "API health",
        description: "Checks database connectivity (and Redis when `REDIS_ENABLED=true`).",
        parameters: [
          {
            name: "strict",
            in: "query",
            description: "When `true` and `REDIS_ENABLED=true`, returns `503` if Redis is unreachable instead of `200` with `X-Health-Redis: degraded`.",
            required: false,
            style: "form",
            explode: true,
            schema: {
              type: "boolean",
              default: false
            }
          }
        ],
        responses: {
          "200": {
            description: "Service is healthy (or Redis is degraded when `strict` is not `true`).",
            headers: {
              "X-Health-Redis": {
                description: "Present with value `degraded` when `REDIS_ENABLED=true` and Redis is unreachable while `strict` is not `true`.",
                schema: {
                  type: "string",
                  enum: ["degraded"]
                }
              }
            },
            content: {
              "text/plain": {
                schema: {
                  type: "string"
                },
                example: "OK"
              }
            }
          },
          "503": {
            description: "Database is unreachable, or Redis is unreachable when `strict=true`.",
            headers: {
              "X-Health-Redis": {
                description: "Present with value `degraded` when Redis failed the strict health check.",
                schema: {
                  type: "string",
                  enum: ["degraded"]
                }
              }
            },
            content: {
              "text/plain": {
                schema: {
                  type: "string"
                },
                examples: {
                  database: {
                    summary: "Database unavailable",
                    value: "Database unavailable"
                  },
                  redis: {
                    summary: "Redis unavailable (strict=true)",
                    value: "Redis unavailable"
                  }
                }
              }
            }
          }
        }
      }
    },
    "/links": {
      get: {
        tags: ["links"],
        summary: "List links",
        description: "Get a paginated list of the authenticated user's links.",
        parameters: [
          ...paginationParameters,
          {
            name: "search",
            in: "query",
            description: "Case-insensitive substring search across description, address, target, and domain.",
            required: false,
            style: "form",
            explode: true,
            schema: {
              type: "string"
            }
          },
          {
            name: "domain",
            in: "query",
            description: "Filter links by domain address (pass `DEFAULT_DOMAIN` to match links on the default domain).",
            required: false,
            style: "form",
            explode: true,
            schema: {
              type: "string"
            }
          },
          {
            name: "sort",
            in: "query",
            description: "Field to sort results by.",
            required: false,
            style: "form",
            explode: true,
            schema: {
              type: "string",
              enum: ["created_at", "target", "short_link", "views"],
              default: "created_at"
            }
          },
          {
            name: "order",
            in: "query",
            description: "Sort direction.",
            required: false,
            style: "form",
            explode: true,
            schema: {
              type: "string",
              enum: ["asc", "desc"],
              default: "desc"
            }
          }
        ],
        responses: {
          "200": {
            description: "List of links",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/LinksList"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" }
        },
        security: authSecurity
      },
      post: {
        tags: ["links"],
        summary: "Create a short link",
        description: "Create a new short link. Authentication is required when `DISALLOW_ANONYMOUS_LINKS=true` (default).",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/CreateLinkBody"
              }
            }
          }
        },
        responses: {
          "201": {
            description: "Created link",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/Link"
                }
              }
            }
          },
          "200": {
            description: "Existing link returned because `reuse` was `true` and a matching link already existed.",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/Link"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        },
        security: [
          { APIKeyAuth: [] },
          { CookieAuth: [] },
          {}
        ]
      }
    },
    "/links/check-slug": {
      get: {
        tags: ["links"],
        summary: "Check custom slug availability",
        description: "Check whether a custom slug is valid, unreserved, and available on the requested (or user default) domain.",
        parameters: [
          {
            name: "customurl",
            in: "query",
            required: true,
            description: "Candidate custom slug to check.",
            schema: {
              type: "string",
              minLength: 1,
              maxLength: 64
            }
          },
          {
            name: "domain",
            in: "query",
            required: false,
            description: "Target domain address (defaults to the user's default domain or `DEFAULT_DOMAIN`).",
            schema: {
              type: "string"
            }
          }
        ],
        responses: {
          "200": {
            description: "Slug availability result",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/CheckSlugResponse"
                }
              }
            }
          },
          "400": {
            description: "Missing slug or invalid/unauthorized domain",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/CheckSlugResponse"
                }
              }
            }
          },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        },
        security: authSecurity
      }
    },
    "/links/bulk-delete": {
      post: {
        tags: ["links"],
        summary: "Bulk delete links",
        description: "Delete multiple links belonging to the authenticated user by UUID list or by filter (`all: true`).",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/BulkDeleteLinksBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Links deleted successfully",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/BulkDeleteLinksResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        },
        security: authSecurity
      }
    },
    "/links/report": {
      post: {
        tags: ["links"],
        summary: "Report a link",
        description: "Report an abusive link hosted on `DEFAULT_DOMAIN` or a registered custom/shared domain. Requires `MAIL_ENABLED=true` and `REPORT_EMAIL`.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/ReportLinkBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Report submitted",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/MessageResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        }
      }
    },
    "/links/{id}": {
      delete: {
        tags: ["links"],
        summary: "Delete a link",
        description: "Delete a link by UUID (owner or admin).",
        parameters: [uuidIdParam],
        responses: {
          "200": {
            description: "Deleted link successfully",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/MessageResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" }
        },
        security: authSecurity
      },
      patch: {
        tags: ["links"],
        summary: "Update a link",
        description: "Update one or more fields of a link by UUID. At least one field must change.",
        parameters: [uuidIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/UpdateLinkBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Updated link successfully",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/Link"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        },
        security: authSecurity
      }
    },
    "/links/{id}/stats": {
      get: {
        tags: ["links"],
        summary: "Get link stats",
        description: "Get visit statistics for a link by UUID.",
        parameters: [uuidIdParam],
        responses: {
          "200": {
            description: "Link stats",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/Stats"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        },
        security: authSecurity
      }
    },
    "/links/{id}/protected": {
      post: {
        tags: ["links"],
        summary: "Unlock a password-protected link",
        description: "Verify the password for a protected link and retrieve its target URL.",
        parameters: [uuidIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/ProtectedLinkBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Password verified",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    target: {
                      type: "string"
                    }
                  }
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        }
      }
    },
    "/links/admin": {
      get: {
        tags: ["admin"],
        summary: "List all links (Admin)",
        description: "Get a paginated, filterable list of all links across all users. Admin only.",
        parameters: [
          ...paginationParameters,
          {
            name: "search",
            in: "query",
            description: "Search across description, address, and target.",
            required: false,
            schema: { type: "string" }
          },
          {
            name: "user",
            in: "query",
            description: "Filter by user email substring or numeric user ID.",
            required: false,
            schema: { type: "string" }
          },
          {
            name: "domain",
            in: "query",
            description: "Filter by domain address (pass `DEFAULT_DOMAIN` for links without a custom domain).",
            required: false,
            schema: { type: "string" }
          },
          {
            name: "banned",
            in: "query",
            description: "Filter by banned status.",
            required: false,
            schema: { type: "boolean" }
          },
          {
            name: "anonymous",
            in: "query",
            description: "Filter by whether the link has no owner.",
            required: false,
            schema: { type: "boolean" }
          },
          {
            name: "has_domain",
            in: "query",
            description: "Filter by whether the link uses a custom domain.",
            required: false,
            schema: { type: "boolean" }
          }
        ],
        responses: {
          "200": {
            description: "List of links (admin view)",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/AdminLinksList"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" }
        },
        security: authSecurity
      }
    },
    "/links/admin/{id}": {
      patch: {
        tags: ["admin"],
        summary: "Update any link (Admin)",
        description: "Update any user's link by UUID. Admin only.",
        parameters: [uuidIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/UpdateLinkBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Updated link successfully",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/Link"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" }
        },
        security: authSecurity
      }
    },
    "/links/admin/ban/{id}": {
      post: {
        tags: ["admin"],
        summary: "Ban a link (Admin)",
        description: "Ban a link by UUID and optionally ban its target domain, target host IP, owner, or all owner links. Admin only.",
        parameters: [uuidIdParam],
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/BanLinkBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Link banned successfully",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/MessageResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" }
        },
        security: authSecurity
      }
    },
    "/domains": {
      post: {
        tags: ["domains"],
        summary: "Create a custom domain",
        description: "Add a personal custom domain for the authenticated user (restricted to admins when `DISALLOW_CUSTOM_DOMAINS=true`).",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/CreateDomainBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Created domain",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/Domain"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        },
        security: authSecurity
      }
    },
    "/domains/{id}": {
      patch: {
        tags: ["domains"],
        summary: "Update a custom domain's homepage",
        description: "Update or clear the homepage redirect URL of a personal custom domain by UUID (pass `null` or `\"\"` to reset to `DEFAULT_DOMAIN`).",
        parameters: [uuidIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/UpdateDomainBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Updated domain",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/Domain"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        },
        security: authSecurity
      },
      delete: {
        tags: ["domains"],
        summary: "Delete a custom domain",
        description: "Detach a personal custom domain by UUID.",
        parameters: [uuidIdParam],
        responses: {
          "200": {
            description: "Deleted domain successfully",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/MessageResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" }
        },
        security: authSecurity
      }
    },
    "/domains/admin": {
      get: {
        tags: ["admin"],
        summary: "List all domains (Admin)",
        description: "Get a paginated, filterable list of all domains. Admin only.",
        parameters: [
          ...paginationParameters,
          {
            name: "search",
            in: "query",
            description: "Search across domain address and homepage.",
            required: false,
            schema: { type: "string" }
          },
          {
            name: "user",
            in: "query",
            description: "Filter by owner email substring or numeric user ID.",
            required: false,
            schema: { type: "string" }
          },
          {
            name: "banned",
            in: "query",
            description: "Filter by banned status.",
            required: false,
            schema: { type: "boolean" }
          },
          {
            name: "owner",
            in: "query",
            description: "Filter by whether the domain has an owner.",
            required: false,
            schema: { type: "boolean" }
          },
          {
            name: "links",
            in: "query",
            description: "Filter by whether the domain has links.",
            required: false,
            schema: { type: "boolean" }
          },
          {
            name: "shared",
            in: "query",
            description: "Filter by whether the domain is shared with all users.",
            required: false,
            schema: { type: "boolean" }
          }
        ],
        responses: {
          "200": {
            description: "List of domains (admin view)",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/AdminDomainsList"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" }
        },
        security: authSecurity
      },
      post: {
        tags: ["admin"],
        summary: "Add a domain (Admin)",
        description: "Add a domain (optionally marked banned or shared). Admin only.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/CreateDomainAdminBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Domain added successfully",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/MessageResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" }
        },
        security: authSecurity
      }
    },
    "/domains/admin/{id}": {
      patch: {
        tags: ["admin"],
        summary: "Update a domain's homepage (Admin)",
        description: "Update or clear the homepage redirect URL of any domain by numeric ID (pass `null` or `\"\"` to reset to `DEFAULT_DOMAIN`). Admin only.",
        parameters: [numericIdParam],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/UpdateDomainBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Updated domain",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/Domain"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" }
        },
        security: authSecurity
      },
      delete: {
        tags: ["admin"],
        summary: "Delete a domain (Admin)",
        description: "Permanently delete a domain by numeric ID. Admin only.",
        parameters: [
          numericIdParam,
          {
            name: "links",
            in: "query",
            description: "When `true`, deletes all links on this domain; otherwise detaches them to the default domain.",
            required: false,
            schema: {
              type: "boolean",
              default: false
            }
          }
        ],
        responses: {
          "200": {
            description: "Domain deleted successfully",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/MessageResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "409": { $ref: "#/components/responses/Conflict" }
        },
        security: authSecurity
      }
    },
    "/domains/admin/ban/{id}": {
      post: {
        tags: ["admin"],
        summary: "Ban a domain (Admin)",
        description: "Ban a domain by numeric ID and optionally ban its owner and links. Admin only.",
        parameters: [numericIdParam],
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/BanDomainBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Domain banned successfully",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/MessageResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" }
        },
        security: authSecurity
      }
    },
    "/domains/admin/share/{id}": {
      post: {
        tags: ["admin"],
        summary: "Toggle shared domain status (Admin)",
        description: "Toggle whether a domain is shared with all users by numeric ID. Admin only.",
        parameters: [numericIdParam],
        responses: {
          "200": {
            description: "Domain share status toggled",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    shared: {
                      type: "boolean"
                    },
                    message: {
                      type: "string"
                    }
                  }
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" }
        },
        security: authSecurity
      }
    },
    "/auth/login": {
      post: {
        tags: ["auth"],
        summary: "Log in with email and password",
        description: "Authenticate using email and password and receive a JWT token. Disabled when `DISALLOW_LOGIN_FORM=true`.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/AuthCredentialsBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Authenticated",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/TokenResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        }
      }
    },
    "/auth/logout": {
      post: {
        tags: ["auth"],
        summary: "Log out current session",
        description: "Revoke the active JWT session (increments `token_version`) and clear the session cookie.",
        responses: {
          "200": {
            description: "Logged out",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/MessageResponse"
                }
              }
            }
          },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        },
        security: [{ CookieAuth: [] }, {}]
      }
    },
    "/auth/signup": {
      post: {
        tags: ["auth"],
        summary: "Register a new account",
        description: "Create a new user account when `DISALLOW_REGISTRATION=false` and initial admin setup is complete. Returns a JWT token when `MAIL_ENABLED=false`, or a verification notice when `MAIL_ENABLED=true`.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/AuthCredentialsBody"
              }
            }
          }
        },
        responses: {
          "201": {
            description: "Account created (or verification email queued)",
            content: {
              "application/json": {
                schema: {
                  oneOf: [
                    { $ref: "#/components/schemas/TokenResponse" },
                    { $ref: "#/components/schemas/MessageResponse" }
                  ]
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        }
      }
    },
    "/auth/create-admin": {
      post: {
        tags: ["auth"],
        summary: "Create initial admin account",
        description: "Bootstrap the very first admin account on a fresh instance. Requires `bootstrap_secret` (or `X-Bootstrap-Secret` header) when `ADMIN_BOOTSTRAP_SECRET` is configured.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/CreateAdminBody"
              }
            }
          }
        },
        responses: {
          "201": {
            description: "Admin account created",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/TokenResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        }
      }
    },
    "/auth/change-password": {
      post: {
        tags: ["auth"],
        summary: "Change password",
        description: "Change the authenticated user's password and rotate session tokens. Disabled when `DISALLOW_LOGIN_FORM=true`. Requires cookie session authentication.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/ChangePasswordBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Password changed",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/MessageResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        },
        security: [{ CookieAuth: [] }]
      }
    },
    "/auth/change-email": {
      post: {
        tags: ["auth"],
        summary: "Request email address change",
        description: "Send a verification email to confirm a new email address. Requires `MAIL_ENABLED=true`, `DISALLOW_LOGIN_FORM=false`, and cookie session authentication.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/AuthCredentialsBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Email change request accepted",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/MessageResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        },
        security: [{ CookieAuth: [] }]
      }
    },
    "/auth/reset-password": {
      post: {
        tags: ["auth"],
        summary: "Request password reset",
        description: "Request a password reset email for an account. Requires `MAIL_ENABLED=true` and `DISALLOW_LOGIN_FORM=false`.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/ResetPasswordBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Password reset request accepted",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/MessageResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        }
      }
    },
    "/auth/new-password": {
      post: {
        tags: ["auth"],
        summary: "Complete password reset",
        description: "Set a new password using a valid reset token (revokes active sessions and API keys). Disabled when `DISALLOW_LOGIN_FORM=true`.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/NewPasswordBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Password reset complete",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/MessageResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        }
      }
    },
    "/auth/verify": {
      post: {
        tags: ["auth"],
        summary: "Verify account email",
        description: "Confirm an account verification token sent via email.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/VerifyAccountBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Account verified",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/MessageResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        }
      }
    },
    "/auth/verify-email": {
      post: {
        tags: ["auth"],
        summary: "Confirm email change",
        description: "Confirm a pending email-change token sent to the new address.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/VerifyChangeEmailBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Email address updated",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/MessageResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        }
      }
    },
    "/auth/apikey": {
      post: {
        tags: ["auth", "users"],
        summary: "Generate or regenerate API key",
        description: "Generate a new API key for the authenticated user (replaces any existing key; returned once). Requires cookie session authentication.",
        responses: {
          "201": {
            description: "Generated API key",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/GenerateApiKeyResponse"
                }
              }
            }
          },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        },
        security: [{ CookieAuth: [] }]
      },
      delete: {
        tags: ["auth", "users"],
        summary: "Revoke active API key",
        description: "Immediately revoke and delete the authenticated user's active API key. Requires cookie session authentication.",
        responses: {
          "200": {
            description: "API key revoked",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/MessageResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        },
        security: [{ CookieAuth: [] }]
      }
    },
    "/users": {
      get: {
        tags: ["users"],
        summary: "Get current user info",
        description: "Get the authenticated user's profile, default domain, and available domains.",
        responses: {
          "200": {
            description: "User info",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/User"
                }
              }
            }
          },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" }
        },
        security: authSecurity
      }
    },
    "/users/default-domain": {
      post: {
        tags: ["users"],
        summary: "Set default domain",
        description: "Set or clear the authenticated user's default shortener domain.",
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/SetDefaultDomainBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Default domain updated",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/SetDefaultDomainResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" }
        },
        security: authSecurity
      },
      patch: {
        tags: ["users"],
        summary: "Update default domain",
        description: "Set or clear the authenticated user's default shortener domain (alias of `POST /users/default-domain`).",
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/SetDefaultDomainBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Default domain updated",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/SetDefaultDomainResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" }
        },
        security: authSecurity
      }
    },
    "/users/delete": {
      post: {
        tags: ["users"],
        summary: "Delete current user account",
        description: "Permanently delete the authenticated user's account after confirming their current password (or `confirm_email` when `DISALLOW_LOGIN_FORM=true`).",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/DeleteUserBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "Account deleted",
            content: {
              "text/plain": {
                schema: {
                  type: "string"
                },
                example: "OK"
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "429": { $ref: "#/components/responses/TooManyRequests" }
        },
        security: authSecurity
      }
    },
    "/users/admin": {
      get: {
        tags: ["admin"],
        summary: "List all users (Admin)",
        description: "Get a paginated, filterable list of all users. Admin only.",
        parameters: [
          ...paginationParameters,
          {
            name: "search",
            in: "query",
            description: "Filter by email substring or numeric user ID.",
            required: false,
            schema: { type: "string" }
          },
          {
            name: "role",
            in: "query",
            description: "Filter by user role.",
            required: false,
            schema: {
              type: "string",
              enum: ["USER", "ADMIN"]
            }
          },
          {
            name: "verified",
            in: "query",
            description: "Filter by email verification status.",
            required: false,
            schema: { type: "boolean" }
          },
          {
            name: "banned",
            in: "query",
            description: "Filter by banned status.",
            required: false,
            schema: { type: "boolean" }
          },
          {
            name: "domains",
            in: "query",
            description: "Filter by whether the user owns custom domains.",
            required: false,
            schema: { type: "boolean" }
          },
          {
            name: "links",
            in: "query",
            description: "Filter by whether the user has created links.",
            required: false,
            schema: { type: "boolean" }
          }
        ],
        responses: {
          "200": {
            description: "List of users (admin view)",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/AdminUsersList"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" }
        },
        security: authSecurity
      },
      post: {
        tags: ["admin"],
        summary: "Create a user (Admin)",
        description: "Create a new user account. Admin only.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/CreateUserAdminBody"
              }
            }
          }
        },
        responses: {
          "201": {
            description: "User created successfully",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/MessageResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" }
        },
        security: authSecurity
      }
    },
    "/users/admin/{id}": {
      delete: {
        tags: ["admin"],
        summary: "Delete a user (Admin)",
        description: "Permanently delete a user account by numeric ID (cannot delete own account). Admin only.",
        parameters: [numericIdParam],
        responses: {
          "200": {
            description: "User deleted successfully",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/MessageResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" }
        },
        security: authSecurity
      }
    },
    "/users/admin/ban/{id}": {
      post: {
        tags: ["admin"],
        summary: "Ban a user (Admin)",
        description: "Ban a non-admin user by numeric ID (revokes sessions and API key) and optionally ban their links and domains. Admin only.",
        parameters: [numericIdParam],
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: {
                $ref: "#/components/schemas/BanUserBody"
              }
            }
          }
        },
        responses: {
          "200": {
            description: "User banned successfully",
            content: {
              "application/json": {
                schema: {
                  $ref: "#/components/schemas/MessageResponse"
                }
              }
            }
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthorized" },
          "403": { $ref: "#/components/responses/Forbidden" }
        },
        security: authSecurity
      }
    }
  },
  components: {
    responses: {
      BadRequest: {
        description: "Invalid request or validation error.",
        content: {
          "application/json": {
            schema: {
              $ref: "#/components/schemas/Error"
            }
          }
        }
      },
      Unauthorized: {
        description: "Missing or invalid authentication credentials.",
        content: {
          "application/json": {
            schema: {
              $ref: "#/components/schemas/Error"
            }
          }
        }
      },
      Forbidden: {
        description: "Insufficient permissions, banned resource/account, or disabled feature.",
        content: {
          "application/json": {
            schema: {
              $ref: "#/components/schemas/Error"
            }
          }
        }
      },
      NotFound: {
        description: "Requested resource was not found.",
        content: {
          "application/json": {
            schema: {
              $ref: "#/components/schemas/Error"
            }
          }
        }
      },
      Conflict: {
        description: "Operation conflicts with an existing resource (for example, detaching a slug that already exists on the default domain).",
        content: {
          "application/json": {
            schema: {
              $ref: "#/components/schemas/Error"
            }
          }
        }
      },
      TooManyRequests: {
        description: "Rate limit exceeded.",
        content: {
          "application/json": {
            schema: {
              $ref: "#/components/schemas/Error"
            }
          }
        }
      }
    },
    schemas: {
      Error: {
        type: "object",
        properties: {
          error: {
            type: "string"
          }
        }
      },
      MessageResponse: {
        type: "object",
        properties: {
          message: {
            type: "string"
          }
        }
      },
      Link: {
        type: "object",
        properties: {
          id: {
            type: "string",
            format: "uuid"
          },
          address: {
            type: "string"
          },
          banned: {
            type: "boolean",
            default: false
          },
          created_at: {
            type: "string",
            format: "date-time"
          },
          updated_at: {
            type: "string",
            format: "date-time"
          },
          description: {
            type: "string",
            nullable: true
          },
          domain: {
            type: "string",
            nullable: true
          },
          expire_in: {
            type: "string",
            format: "date-time",
            nullable: true
          },
          max_clicks: {
            type: "integer",
            minimum: 1,
            nullable: true
          },
          link: {
            type: "string"
          },
          password: {
            type: "boolean",
            default: false
          },
          target: {
            type: "string"
          },
          visit_count: {
            type: "number"
          }
        }
      },
      Domain: {
        type: "object",
        properties: {
          id: {
            type: "string",
            format: "uuid"
          },
          address: {
            type: "string"
          },
          banned: {
            type: "boolean",
            default: false
          },
          shared: {
            type: "boolean",
            default: false
          },
          homepage: {
            type: "string"
          },
          is_http_homepage: {
            type: "boolean"
          },
          created_at: {
            type: "string",
            format: "date-time"
          },
          updated_at: {
            type: "string",
            format: "date-time"
          }
        }
      },
      User: {
        type: "object",
        properties: {
          has_apikey: {
            type: "boolean"
          },
          email: {
            type: "string",
            format: "email"
          },
          default_domain: {
            type: "string"
          },
          domains: {
            type: "array",
            items: {
              $ref: "#/components/schemas/Domain"
            }
          }
        }
      },
      StatsItem: {
        type: "object",
        properties: {
          stats: {
            $ref: "#/components/schemas/StatsItem_stats"
          },
          views: {
            type: "array",
            items: {
              type: "number"
            }
          },
          total: {
            type: "number"
          }
        }
      },
      Stats: {
        type: "object",
        properties: {
          lastDay: {
            $ref: "#/components/schemas/StatsItem"
          },
          lastWeek: {
            $ref: "#/components/schemas/StatsItem"
          },
          lastMonth: {
            $ref: "#/components/schemas/StatsItem"
          },
          lastYear: {
            $ref: "#/components/schemas/StatsItem"
          },
          updatedAt: {
            type: "string",
            format: "date-time"
          },
          id: {
            type: "string",
            format: "uuid"
          },
          address: {
            type: "string"
          },
          banned: {
            type: "boolean",
            default: false
          },
          created_at: {
            type: "string",
            format: "date-time"
          },
          updated_at: {
            type: "string",
            format: "date-time"
          },
          description: {
            type: "string",
            nullable: true
          },
          domain: {
            type: "string",
            nullable: true
          },
          expire_in: {
            type: "string",
            format: "date-time",
            nullable: true
          },
          max_clicks: {
            type: "integer",
            minimum: 1,
            nullable: true
          },
          link: {
            type: "string"
          },
          password: {
            type: "boolean",
            default: false
          },
          target: {
            type: "string"
          },
          visit_count: {
            type: "number"
          }
        }
      },
      StatsItem_stats_entry: {
        type: "object",
        properties: {
          name: {
            type: "string"
          },
          value: {
            type: "number"
          }
        }
      },
      StatsItem_stats: {
        type: "object",
        properties: {
          browser: {
            type: "array",
            items: {
              $ref: "#/components/schemas/StatsItem_stats_entry"
            }
          },
          os: {
            type: "array",
            items: {
              $ref: "#/components/schemas/StatsItem_stats_entry"
            }
          },
          country: {
            type: "array",
            items: {
              $ref: "#/components/schemas/StatsItem_stats_entry"
            }
          },
          referrer: {
            type: "array",
            items: {
              $ref: "#/components/schemas/StatsItem_stats_entry"
            }
          }
        }
      },
      LinksList: {
        type: "object",
        properties: {
          limit: {
            type: "integer",
            default: 10
          },
          skip: {
            type: "integer",
            default: 0
          },
          total: {
            type: "integer",
            default: 0
          },
          data: {
            type: "array",
            items: {
              $ref: "#/components/schemas/Link"
            }
          }
        }
      },
      AdminLink: {
        type: "object",
        properties: {
          id: { type: "string", format: "uuid" },
          uuid: { type: "string", format: "uuid" },
          address: { type: "string" },
          banned: { type: "boolean" },
          created_at: { type: "string", format: "date-time" },
          updated_at: { type: "string", format: "date-time" },
          description: { type: "string", nullable: true },
          domain: { type: "string" },
          domain_id: { type: "integer", nullable: true },
          email: { type: "string", nullable: true },
          expire_in: { type: "string", format: "date-time", nullable: true },
          max_clicks: { type: "integer", minimum: 1, nullable: true },
          max_clicks_formatted: { type: "string", nullable: true },
          is_click_limit_reached: { type: "boolean" },
          is_expired: { type: "boolean" },
          has_short_or_expired_expiry: { type: "boolean" },
          is_http_target: { type: "boolean" },
          password: { type: "boolean" },
          target: { type: "string" },
          user_id: { type: "integer", nullable: true },
          visit_count: { type: "string" },
          relative_created_at: { type: "string" },
          relative_expire_in: { type: "string", nullable: true },
          edit_expire_in: { type: "string" },
          link: {
            type: "object",
            properties: {
              address: { type: "string" },
              link: { type: "string" },
              url: { type: "string" }
            }
          }
        }
      },
      AdminLinksList: {
        type: "object",
        properties: {
          limit: { type: "integer", default: 10 },
          skip: { type: "integer", default: 0 },
          total: { type: "integer", default: 0 },
          data: {
            type: "array",
            items: {
              $ref: "#/components/schemas/AdminLink"
            }
          }
        }
      },
      AdminDomain: {
        type: "object",
        properties: {
          id: { type: "integer" },
          uuid: { type: "string", format: "uuid" },
          address: { type: "string" },
          homepage: { type: "string", nullable: true },
          is_http_homepage: { type: "boolean" },
          banned: { type: "boolean" },
          shared: { type: "boolean" },
          user_id: { type: "integer", nullable: true },
          email: { type: "string", nullable: true },
          links_count: { type: "string" },
          created_at: { type: "string", format: "date-time" },
          updated_at: { type: "string", format: "date-time" },
          relative_created_at: { type: "string" },
          relative_updated_at: { type: "string" }
        }
      },
      AdminDomainsList: {
        type: "object",
        properties: {
          limit: { type: "integer", default: 10 },
          skip: { type: "integer", default: 0 },
          total: { type: "integer", default: 0 },
          data: {
            type: "array",
            items: {
              $ref: "#/components/schemas/AdminDomain"
            }
          }
        }
      },
      AdminUser: {
        type: "object",
        properties: {
          id: { type: "integer" },
          email: { type: "string", format: "email" },
          verified: { type: "boolean" },
          role: { type: "string", enum: ["USER", "ADMIN"] },
          banned: { type: "boolean" },
          banned_by_id: { type: "integer", nullable: true },
          domains: { type: "string", nullable: true },
          links_count: { type: "string" },
          created_at: { type: "string", format: "date-time" },
          updated_at: { type: "string", format: "date-time" },
          relative_created_at: { type: "string" },
          relative_updated_at: { type: "string" }
        }
      },
      AdminUsersList: {
        type: "object",
        properties: {
          limit: { type: "integer", default: 10 },
          skip: { type: "integer", default: 0 },
          total: { type: "integer", default: 0 },
          data: {
            type: "array",
            items: {
              $ref: "#/components/schemas/AdminUser"
            }
          }
        }
      },
      CreateLinkBody: {
        type: "object",
        required: ["target"],
        properties: {
          target: {
            type: "string",
            minLength: 1,
            maxLength: 2040
          },
          description: {
            type: "string",
            minLength: 1,
            maxLength: 2040
          },
          expire_in: {
            type: "string",
            description: "Relative duration string (e.g. `2 hours`) or ISO 8601 datetime (1 minute to 100 years in the future).",
            example: "2 hours"
          },
          max_clicks: {
            type: "integer",
            minimum: 1,
            maximum: 2147483647,
            description: "Optional maximum number of clicks allowed before the link becomes unavailable (authenticated users only).",
            example: 100
          },
          password: {
            type: "string",
            minLength: 6,
            maxLength: 64,
            description: "Optional password protection (authenticated users only)."
          },
          customurl: {
            type: "string",
            minLength: 1,
            maxLength: 64,
            description: "Optional custom slug (authenticated users only)."
          },
          reuse: {
            type: "boolean",
            default: false,
            description: "Reuse an existing active link for the same target and domain (authenticated users only)."
          },
          domain: {
            type: "string",
            description: "Optional custom or shared domain address (authenticated users only)."
          }
        }
      },
      UpdateLinkBody: {
        type: "object",
        properties: {
          target: {
            type: "string",
            minLength: 1,
            maxLength: 2040
          },
          address: {
            type: "string",
            minLength: 1,
            maxLength: 64
          },
          description: {
            type: "string",
            maxLength: 2040,
            nullable: true,
            description: "Pass `null` or `\"\"` to clear the existing description."
          },
          expire_in: {
            type: "string",
            nullable: true,
            description: "Relative duration string or ISO 8601 datetime (1 minute to 100 years in the future). Pass `null` or `\"\"` to remove expiration.",
            example: "2 days"
          },
          clear_expire_in: {
            type: "boolean",
            default: false,
            description: "Explicitly remove an existing expiration (useful when the link is already expired or has less than 60 seconds remaining)."
          },
          max_clicks: {
            nullable: true,
            oneOf: [
              {
                type: "integer",
                minimum: 1,
                maximum: 2147483647
              },
              {
                type: "string",
                enum: [""]
              }
            ],
            description: "Maximum number of clicks allowed. Pass `null` or `\"\"` to remove the click limit.",
            example: 100
          },
          password: {
            nullable: true,
            oneOf: [
              {
                type: "string",
                minLength: 6,
                maxLength: 64
              },
              {
                type: "string",
                enum: [""]
              }
            ],
            description: "Pass `null` or `\"\"` to remove password protection."
          }
        }
      },
      BulkDeleteLinksBody: {
        type: "object",
        properties: {
          ids: {
            type: "array",
            minItems: 1,
            maxItems: 500,
            description: "UUIDs of links to delete (required unless `all` is `true`).",
            items: {
              type: "string",
              format: "uuid"
            }
          },
          all: {
            type: "boolean",
            default: false,
            description: "Delete all user links matching optional `domain` and `search` filters."
          },
          domain: {
            type: "string",
            maxLength: 255
          },
          search: {
            type: "string",
            maxLength: 2040
          }
        }
      },
      BulkDeleteLinksResponse: {
        type: "object",
        properties: {
          message: {
            type: "string"
          },
          count: {
            type: "integer"
          }
        }
      },
      ProtectedLinkBody: {
        type: "object",
        required: ["password"],
        properties: {
          password: {
            type: "string",
            minLength: 3,
            maxLength: 64
          }
        }
      },
      ReportLinkBody: {
        type: "object",
        required: ["link"],
        properties: {
          link: {
            type: "string",
            maxLength: 2040,
            description: "Short link URL on `DEFAULT_DOMAIN` or a registered custom/shared domain to report."
          }
        }
      },
      BanLinkBody: {
        type: "object",
        properties: {
          host: {
            type: "boolean",
            default: false,
            description: "Also ban the target domain's resolved host IP."
          },
          domain: {
            type: "boolean",
            default: false,
            description: "Also ban the target URL's domain."
          },
          user: {
            type: "boolean",
            default: false,
            description: "Also ban the link's owner (non-admin only)."
          },
          userLinks: {
            type: "boolean",
            default: false,
            description: "Also ban all links created by the link's owner."
          }
        }
      },
      CreateDomainBody: {
        type: "object",
        required: ["address"],
        properties: {
          address: {
            type: "string",
            minLength: 3,
            maxLength: 64
          },
          homepage: {
            type: "string",
            maxLength: 2040
          }
        }
      },
      UpdateDomainBody: {
        type: "object",
        required: ["homepage"],
        properties: {
          homepage: {
            type: "string",
            maxLength: 2040,
            nullable: true,
            description: "Homepage redirect URL for the domain. Pass `null` or `\"\"` to clear and redirect to `DEFAULT_DOMAIN`."
          }
        }
      },
      GenerateApiKeyResponse: {
        type: "object",
        properties: {
          apikey: {
            type: "string",
            description: "Newly generated API key (shown once)."
          }
        }
      },
      CreateDomainAdminBody: {
        type: "object",
        required: ["address"],
        properties: {
          address: {
            type: "string",
            minLength: 3,
            maxLength: 64
          },
          homepage: {
            type: "string",
            maxLength: 2040
          },
          banned: {
            type: "boolean",
            default: false
          },
          shared: {
            type: "boolean",
            default: false
          }
        }
      },
      BanDomainBody: {
        type: "object",
        properties: {
          links: {
            type: "boolean",
            default: false,
            description: "Also ban all links on this domain."
          },
          user: {
            type: "boolean",
            default: false,
            description: "Also ban the domain's owner (non-admin only)."
          }
        }
      },
      SetDefaultDomainBody: {
        type: "object",
        properties: {
          domain: {
            type: "string",
            nullable: true,
            description: "Domain address to set as default. Omit or pass `null` / `\"\"` / `DEFAULT_DOMAIN` to reset to the site default."
          }
        }
      },
      SetDefaultDomainResponse: {
        type: "object",
        properties: {
          default_domain: {
            type: "string"
          },
          message: {
            type: "string"
          }
        }
      },
      CheckSlugResponse: {
        type: "object",
        properties: {
          available: {
            type: "boolean"
          },
          reason: {
            type: "string",
            enum: ["available", "taken", "reserved", "invalid", "empty", "invalid_domain"]
          }
        }
      },
      TokenResponse: {
        type: "object",
        properties: {
          token: {
            type: "string"
          }
        }
      },
      AuthCredentialsBody: {
        type: "object",
        required: ["email", "password"],
        properties: {
          email: {
            type: "string",
            format: "email",
            maxLength: 255
          },
          password: {
            type: "string",
            minLength: 8,
            maxLength: 64
          }
        }
      },
      CreateAdminBody: {
        type: "object",
        required: ["email", "password"],
        properties: {
          email: {
            type: "string",
            format: "email",
            maxLength: 255
          },
          password: {
            type: "string",
            minLength: 8,
            maxLength: 64
          },
          bootstrap_secret: {
            type: "string",
            description: "Required when `ADMIN_BOOTSTRAP_SECRET` is configured (can alternatively be sent via `X-Bootstrap-Secret` header)."
          }
        }
      },
      ChangePasswordBody: {
        type: "object",
        required: ["currentpassword", "newpassword"],
        properties: {
          currentpassword: {
            type: "string",
            minLength: 8,
            maxLength: 64
          },
          newpassword: {
            type: "string",
            minLength: 8,
            maxLength: 64
          }
        }
      },
      ResetPasswordBody: {
        type: "object",
        required: ["email"],
        properties: {
          email: {
            type: "string",
            format: "email",
            maxLength: 255
          }
        }
      },
      NewPasswordBody: {
        type: "object",
        required: ["reset_password_token", "new_password", "repeat_password"],
        properties: {
          reset_password_token: {
            type: "string",
            format: "uuid"
          },
          new_password: {
            type: "string",
            minLength: 8,
            maxLength: 64
          },
          repeat_password: {
            type: "string",
            minLength: 8,
            maxLength: 64
          }
        }
      },
      VerifyAccountBody: {
        type: "object",
        required: ["verification_token"],
        properties: {
          verification_token: {
            type: "string",
            minLength: 1,
            maxLength: 128
          }
        }
      },
      VerifyChangeEmailBody: {
        type: "object",
        required: ["change_email_token"],
        properties: {
          change_email_token: {
            type: "string",
            minLength: 1,
            maxLength: 128
          }
        }
      },
      DeleteUserBody: {
        type: "object",
        description: "Provide `password` when password login is enabled, or `confirm_email` when `DISALLOW_LOGIN_FORM=true`.",
        properties: {
          password: {
            type: "string",
            minLength: 8,
            maxLength: 64
          },
          confirm_email: {
            type: "string",
            format: "email",
            maxLength: 255
          }
        }
      },
      CreateUserAdminBody: {
        type: "object",
        required: ["email", "password"],
        properties: {
          email: {
            type: "string",
            format: "email",
            maxLength: 255
          },
          password: {
            type: "string",
            minLength: 8,
            maxLength: 64
          },
          role: {
            type: "string",
            enum: ["USER", "ADMIN"],
            default: "USER"
          },
          verified: {
            type: "boolean",
            default: false
          },
          banned: {
            type: "boolean",
            default: false
          },
          verification_email: {
            type: "boolean",
            default: false
          }
        }
      },
      BanUserBody: {
        type: "object",
        properties: {
          links: {
            type: "boolean",
            default: false,
            description: "Also ban all links owned by this user."
          },
          domains: {
            type: "boolean",
            default: false,
            description: "Also ban all domains owned by this user."
          }
        }
      }
    },
    securitySchemes: {
      APIKeyAuth: {
        type: "apiKey",
        name: "X-API-KEY",
        in: "header"
      },
      CookieAuth: {
        type: "apiKey",
        name: "token",
        in: "cookie",
        description: "HttpOnly JWT session cookie issued by web login endpoints."
      }
    }
  }
};
