export function Notice({ ok, error }: { ok?: string; error?: string }) {
  return (
    <>
      {error ? <div className="alert error">{error}</div> : null}
      {ok ? <div className="alert ok">Saved.</div> : null}
    </>
  );
}
