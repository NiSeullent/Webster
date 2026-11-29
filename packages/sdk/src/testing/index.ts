/**
 * @webster/sdk/testing — Node-only helpers: the OpenAPI-validating stub server, a schema sampler and fixture
 * builders. Requires the optional peer dependencies `yaml`, `ajv` and `ajv-formats`.
 */
export * from './stub-server.js';
export * from './sample.js';
export { defaultSpecPath } from './spec-path.js';
export * as fixtures from './fixtures.js';
export { fakeId, randomId, randomToken } from './fixtures.js';
