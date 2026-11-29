/**
 * @webster/sdk/testing — Node-only helpers: the OpenAPI-validating stub server and fixture builders.
 * Requires the optional peer dependencies `yaml`, `ajv` and `ajv-formats`.
 */
export * from './stub-server.js';
export * as fixtures from './fixtures.js';
export { fakeId, randomId, randomToken } from './fixtures.js';
