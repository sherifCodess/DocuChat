// No aliases, query parameters, alternate hosts, databases or credentials in errors.
export function assertDisposablePostgres(url?: string) {
  if (!url || !/^postgresql:\/\/docuchat_test:[A-Za-z0-9_-]+@127\.0\.0\.1:15432\/docuchat_test$/.test(url)) {
    throw new Error("Expected the dedicated DocuChat PostgreSQL test database");
  }
}
