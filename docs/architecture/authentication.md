# Authentication

The app uses Google Identity Services (GIS) for client-side authentication with JWT tokens for API authorization.

## Authentication Flow

### Development Mode

```bash
FLASK_ENV=development
```

In development mode:
- All auth is skipped
- Requests are authenticated as "local@localhost" user
- No Google Sign-In required

Auth can only be off on purpose: an unset or empty `FLASK_ENV` means
`production`, and `E2E_TESTING=true` bypasses auth only together with
`FLASK_ENV=testing` (the E2E server). gunicorn starts the app through
`create_app()`, which runs `Config.validate()` and refuses to start with a
production configuration it rejects.

### Production Mode

1. **Frontend loads GIS library** and renders "Sign in with Google" button. The
   script is injected on demand by `initGoogleSignIn()` (`web/src/auth/google.ts`),
   only when the login screen is shown - signed-in page loads never fetch it
   (Oct 2026). This includes logging out mid-session, which initializes sign-in
   before rendering the button.
2. **User clicks** → Google popup opens
3. **Google returns ID token** to frontend
4. **Frontend sends token** to `POST /auth/google`
5. **Backend validates token** via Google's tokeninfo endpoint
6. **Backend checks email whitelist**, returns JWT. `require_auth` re-checks
   the whitelist on every request, so removing an email from
   `ALLOWED_EMAILS` locks that user out of their live tokens at once
7. **Frontend stores JWT** for subsequent API calls
8. **Frontend schedules automatic token refresh** before expiration

## JWT Token Handling

### Token Lifecycle

- **Expiration**: 7 days (`JWT_EXPIRATION_SECONDS = SECONDS_PER_WEEK`)
- **Auto-refresh**: Frontend refreshes when less than 2 days remain
- **Refresh window**: 48-hour window ensures users can skip a day without getting logged out
- **Page load**: `checkAuth()` validates token and schedules refresh
- **Unreachable server at page load**: only an auth error (401, `AUTH_*`) signs out. A network error, timeout or 5xx keeps the token and retries `/auth/me` (`AUTH_CHECK_RETRY_DELAYS_MS`, at once on the `online` event) behind a "Can't reach Moneypenny - retrying..." toast; before Nov 15 2026 any failure signed out and cleared the drafts
- **Refresh endpoint**: `POST /auth/refresh`
- **User payload**: `/auth/me` and `POST /auth/google` return the same user object (`_user_payload()` in `routes/auth.py`): id, email, name, picture, `is_admin`, and the integration flags `todoist_connected` / `calendar_connected` ([Integrations](../features/integrations.md#connection-flags-at-startup))
- **Logout and failed sign-in** (`logout()` in `state/slices/auth.ts`) also remove the chat list kept on the device ([App Shell](../features/ui-app-shell.md#chat-list-kept-on-the-device-nov-30-2026)); it is drawn before `/auth/me` answers, but only for an unexpired token's own user

### Token Security

- In production, `JWT_SECRET_KEY` must be at least 32 characters, and
  `TOKEN_ENCRYPTION_KEY` must be a valid Fernet key (integration tokens at rest)
- Config validation fails startup (`create_app()`) if either is missing or invalid
- Tokens are signed with HS256 algorithm
- Tokens include user ID and expiration timestamp

### Error Codes

The backend returns distinct error codes for authentication failures:

| Code | Status | Description |
|------|--------|-------------|
| `AUTH_REQUIRED` | 401 | No token provided |
| `AUTH_EXPIRED` | 401 | Token has expired → prompts user to re-login |
| `AUTH_INVALID` | 401 | Token is malformed or signature is invalid |
| `AUTH_FORBIDDEN` | 403 | Valid auth but not authorized for resource |

### Frontend Error Handling

The `ApiError` class provides semantic properties for authentication errors:

```typescript
if (error instanceof ApiError) {
  if (error.isTokenExpired) {
    // Show "Your session has expired. Please sign in again."
    // Redirect to login
  } else if (error.isAuthError) {
    // Handle other auth errors (invalid, missing, etc.)
  }
}
```

**Properties:**
- `ApiError.isTokenExpired`: True when backend returns `AUTH_EXPIRED`
- `ApiError.isAuthError`: True for any 401 or auth-related error code

## @require_auth Decorator

The `@require_auth` decorator injects the authenticated `User` as the first argument to route handlers. That keeps the contract explicit in the function signature.

### Usage Pattern

```python
@api.route("/endpoint", methods=["GET"])
@require_auth
def my_endpoint(user: User) -> dict:
    # user is guaranteed to be a valid User - decorator handles auth errors
    return {"user_id": user.id}
```

### With @validate_request

When combined with `@validate_request`, user comes first, then validated data:

```python
@api.route("/endpoint", methods=["POST"])
@require_auth
@validate_request(MySchema)
def my_endpoint(user: User, data: MySchema) -> dict:
    # user from @require_auth, data from @validate_request
    return {"user_id": user.id, "value": data.value}
```

**Decorator order matters** (applied bottom-to-top):
1. `@validate_request` validates JSON, appends data after user
2. `@require_auth` checks auth, injects user
3. Auth errors return before validation is attempted

## Email Whitelist

Access is controlled via email whitelist in configuration:

```bash
# .env
ALLOWED_EMAILS=user1@example.com,user2@example.com
```

- Only whitelisted emails can authenticate
- Checked after Google token validation
- Returns `AUTH_FORBIDDEN` for non-whitelisted users

## Configuration

```bash
# .env
GOOGLE_CLIENT_ID=your-google-client-id           # For Sign-In (different from Calendar client)
JWT_SECRET_KEY=your-secret-key-min-32-chars       # JWT signing key (min 32 chars in prod)
ALLOWED_EMAILS=user1@example.com,user2@example.com
FLASK_ENV=development                             # Skip auth in dev mode
```

A token lasts 7 days (`Config.JWT_EXPIRATION_SECONDS`, not an env variable).

## Key Files

### Backend

- [jwt_auth.py](../../src/auth/jwt_auth.py) - Token creation, validation, `decode_token_with_status()`, `@require_auth` decorator
- [google_auth.py](../../src/auth/google_auth.py) - Google token verification, email whitelist checking
- [routes/auth.py](../../src/api/routes/auth.py) - `/auth/google`, `/auth/refresh` endpoints
- [config.py](../../src/config.py) - Auth configuration constants

### Frontend

- [google.ts](../../web/src/auth/google.ts) - `scheduleTokenRefresh()`, `checkAuth()`, `performTokenRefresh()`
- [api/http.ts](../../web/src/api/http.ts) - `ApiError` with `isTokenExpired` and `isAuthError` properties
- [startup/auth.ts](../../web/src/core/startup/auth.ts) - Auth check at startup, login overlay, login/logout handlers

## Testing

- **Backend unit tests**: [test_jwt_auth.py](../../tests/unit/test_jwt_auth.py) - JWT token handling
- **Backend unit tests**: [test_google_auth.py](../../tests/unit/test_google_auth.py) - Google token verification
- **Backend integration tests**: [test_routes_auth.py](../../tests/integration/test_routes_auth.py) - Auth endpoints
- **E2E tests**: [auth.spec.ts](../../web/tests/e2e/auth.spec.ts) - Authentication flow

## See Also

- [Rate Limiting](rate-limiting.md) - Per-user rate limiting using authenticated user ID
- [Integrations](../features/integrations.md) - OAuth flows for Todoist and Google Calendar (separate from Sign-In)
- [Error Handling](error-handling.md) - Auth error responses
