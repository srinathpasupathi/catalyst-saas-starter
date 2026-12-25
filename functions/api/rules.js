'use strict';

// Validation and role rules. No Catalyst code here.

const { badRequest, forbidden } = require('./errors');

const ROLES = ['member', 'admin', 'owner'];
const PROJECT_STATUSES = ['active', 'paused', 'done'];
const INVITE_DAYS = 7;

const atLeast = (role, needed) => ROLES.includes(role) && ROLES.indexOf(role) >= ROLES.indexOf(needed);

function requireRole(role, needed) {
  if (!atLeast(role, needed)) throw forbidden();
}

// Reject fields we don't know. Without this, a caller could send workspace_id
// or created_by and hope that it ends up in the row.
function onlyFields(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('Send a JSON object');
  const extra = Object.keys(body).filter((key) => !allowed.includes(key));
  if (extra.length) throw badRequest(`Unknown field: ${extra[0].slice(0, 40)}`);
  return body;
}

function text(value, field, max) {
  if (typeof value !== 'string' || !value.trim()) throw badRequest(`"${field}" is required`);
  const clean = value.trim();
  if (clean.length > max) throw badRequest(`"${field}" can have at most ${max} characters`);
  return clean;
}

function optionalText(value, field, max) {
  if (typeof value !== 'string') throw badRequest(`"${field}" must be text`);
  if (value.length > max) throw badRequest(`"${field}" can have at most ${max} characters`);
  return value.trim();
}

function oneOf(value, field, allowed) {
  if (!allowed.includes(value)) throw badRequest(`"${field}" must be one of: ${allowed.join(', ')}`);
  return value;
}

// Deliberately narrow: this value goes into a ZCQL string, so characters such
// as the apostrophe are refused even though they are legal in an email address.
function email(value) {
  const clean = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (clean.length > 200 || !/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(clean)) {
    throw badRequest('"email" is not an address this app accepts');
  }
  return clean;
}

module.exports = {
  ROLES, PROJECT_STATUSES, INVITE_DAYS,
  atLeast, requireRole, onlyFields, text, optionalText, oneOf, email
};
