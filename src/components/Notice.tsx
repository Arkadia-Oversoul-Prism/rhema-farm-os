export function Notice({ ok, error, message }: { ok?: string; error?: string; message?: string }) {
  return (
    <>
      {error ? (
        <div className="alert error" role="alert">
          {error}
        </div>
      ) : null}
      {ok ? (
        <div className="alert ok" role="status">
          {message ?? "Saved. The record is now on file."}
        </div>
      ) : null}
    </>
  );
}
