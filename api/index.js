'use strict';

const { handleApiRequest, sendError } = require('../lib/apiHandler');

module.exports = async function handler(req, res) {
  try {
    await handleApiRequest(req, res, { scheduler: null, port: 443 });
  } catch (err) {
    console.error('[vercel api error]', err);
    if (!res.headersSent) {
      sendError(res, 500, err.message || 'Internal server error');
    }
  }
};
