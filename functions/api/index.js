'use strict';

const { createHandler } = require('./app');
const { connect } = require('./catalyst');

module.exports = createHandler({ connect });
