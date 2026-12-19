// Eine Datei je Bereich; die Reihenfolge entspricht MESSAGE_NAMESPACES (src/i18n/config.ts).
import common from './common.json';
import nav from './nav.json';
import errors from './errors.json';
import auth from './auth.json';
import account from './account.json';
import dashboard from './dashboard.json';
import sites from './sites.json';
import vlans from './vlans.json';
import customers from './customers.json';
import prefixes from './prefixes.json';
import networks from './networks.json';
import addresses from './addresses.json';
import assignments from './assignments.json';
import users from './users.json';
import audit from './audit.json';
import search from './search.json';
import importExport from './importExport.json';
import portal from './portal.json';
import adminAuth from './adminAuth.json';
import system from './system.json';
import vpn from './vpn.json';

const messages = {
  common,
  nav,
  errors,
  auth,
  account,
  dashboard,
  sites,
  vlans,
  customers,
  prefixes,
  networks,
  addresses,
  assignments,
  users,
  audit,
  search,
  importExport,
  portal,
  adminAuth,
  system,
  vpn,
};

export default messages;
