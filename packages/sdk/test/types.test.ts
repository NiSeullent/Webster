import { describe, expectTypeOf, it } from 'vitest';
import { createClient, type CallInit, type ResponseData, type Schema, type PathParams, type RequestBody, type PagedOperationId } from '../src/index.js';

// Compile-time checks (tsc --noEmit runs over test/); the runtime part only asserts they executed.
describe('generated types', () => {
  it('maps operations to request and response types', () => {
    expectTypeOf<ResponseData<'getMe'>>().toEqualTypeOf<Schema<'Me'>>();
    expectTypeOf<ResponseData<'followUser'>>().toEqualTypeOf<Schema<'FollowState'>>();
    expectTypeOf<ResponseData<'logout'>>().toEqualTypeOf<undefined>();
    expectTypeOf<PathParams<'followUser'>>().toEqualTypeOf<{ userId: string }>();
    expectTypeOf<RequestBody<'login'>>().toEqualTypeOf<Schema<'LoginRequest'>>();
    expectTypeOf<ResponseData<'getSiteBundle'>>().toEqualTypeOf<Response>();
    expectTypeOf<'listNotifications'>().toMatchTypeOf<PagedOperationId>();
    expectTypeOf<CallInit<'login'>>().toHaveProperty('body');

    const api = createClient();
    // @ts-expect-error path params are required
    void (() => api.call('followUser'));
    // @ts-expect-error body is required for login
    void (() => api.call('login', {}));
    // @ts-expect-error unknown operation
    void (() => api.call('notAnOperation'));
    // snake_case wire names
    void (() => api.call('register', { body: { email: 'a@b.co', password: 'x'.repeat(10), handle: 'abc', display_name: 'A' } }));
    // @ts-expect-error camelCase is not a wire name
    void (() => api.call('register', { body: { email: 'a@b.co', password: 'x'.repeat(10), handle: 'abc', displayName: 'A' } }));
  });
});
