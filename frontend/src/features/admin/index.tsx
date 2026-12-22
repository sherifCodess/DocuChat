import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { z } from "zod";
import { result, useSession, id, segment } from "../../shared/session";
import { Confirm, Problem } from "../../shared/ui";
import { useRoles } from "./access";
type Change = { user: string; role: string; revoke: boolean };
export default function Admin() {
  const s = useSession(),
    q = useRoles();
  const [item, choose] = useState<Change>(),
    [issue, error] = useState("");
  const mutation = useMutation({
    mutationFn: ({ user, role, revoke }: Change) => {
      const path = "/admin/users/" + segment(user) + "/roles";
      const shape = result(z.object({ message: z.string() }));
      return revoke
        ? s.write(path + "/" + encodeURIComponent(role), shape, undefined, {
            method: "DELETE",
          })
        : s.write(path, shape, { roleName: role });
    },
    onSuccess: () => {
      choose(undefined);
      void s.client.invalidateQueries();
    },
  });
  if (q.error || !q.data) return <Problem error={q.error} />;
  return (
    <section className="page stack">
      <h1>Role management</h1>
      <p>Use a verified account ID. Changes affect permissions immediately.</p>
      <form
        className="box stack"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const user = String(f.get("user")).trim();
          if (!id.safeParse(user).success) {
            error("Enter a valid CUID or UUID.");
            return;
          }
          mutation.reset();
          error("");
          choose({
            user,
            role: String(f.get("role")),
            revoke: f.get("action") === "revoke",
          });
        }}
      >
        <label>
          User ID
          <input name="user" required />
        </label>
        <label>
          Role
          <select name="role" required defaultValue="">
            <option disabled value="">
              Select a role
            </option>
            {q.data.map((r) => (
              <option key={r.name}>{r.name}</option>
            ))}
          </select>
        </label>
        <label>
          Action
          <select name="action">
            <option value="assign">Assign</option>
            <option value="revoke">Revoke</option>
          </select>
        </label>
        {issue && <p role="alert">{issue}</p>}
        <button className="primary">Review change</button>
        {mutation.isSuccess && <p role="status">{mutation.data.message}</p>}
      </form>
      {q.data.map((r) => (
        <article className="box stack" key={r.name}>
          <h2>
            {r.name}
            {r.isDefault ? " · Default" : ""}
          </h2>
          <p>
            {r.description} · {r.userCount} accounts
          </p>
          <small>{r.permissions.join(", ")}</small>
        </article>
      ))}
      {item && (
        <Confirm
          title={item.revoke ? "Revoke role?" : "Assign role?"}
          action={item.revoke ? "Revoke" : "Assign"}
          error={mutation.error}
          busy={mutation.isPending}
          close={() => choose(undefined)}
          confirm={() => mutation.mutate(item)}
        >
          Apply the change for role <strong>{item.role}</strong> to {item.user}?
        </Confirm>
      )}
    </section>
  );
}
