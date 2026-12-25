import { useCallback, useState } from 'react';
import { api } from './api.js';
import { Notice, useAction, useLoad } from './ui.jsx';

export default function Projects({ workspace }) {
  const base = `/workspaces/${workspace.id}/projects`;
  const [page, setPage] = useState(1);
  const { data, error, refresh } = useLoad(useCallback(() => api('GET', `${base}?page=${page}`), [base, page]));
  const action = useAction();
  const canDelete = workspace.role !== 'member';

  function create(event) {
    event.preventDefault();
    const form = event.currentTarget;
    action.run(async () => {
      await api('POST', base, { name: form.elements.name.value, notes: form.elements.notes.value });
      form.reset();
      await refresh();
    });
  }
  const change = (project, body) => action.run(async () => {
    await api('PATCH', `${base}/${project.id}`, body);
    await refresh();
  });
  const remove = (project) => window.confirm(`Delete "${project.name}"?`) && action.run(async () => {
    await api('DELETE', `${base}/${project.id}`);
    await refresh();
  });

  return (
    <section aria-label="Projects">
      <form className="card" onSubmit={create}>
        <label>Project name<input name="name" required maxLength={120} autoComplete="off" /></label>
        <label>Notes<textarea name="notes" rows={2} maxLength={5000} /></label>
        <button disabled={action.busy}>Add project</button>
      </form>
      <Notice error={action.error || error} />
      {!data && !error && <p role="status">Loading</p>}
      {data?.projects.length === 0 && <p className="empty">No projects here yet.</p>}
      <ul className="list">
        {data?.projects.map((project) => (
          <li key={project.id}>
            <div className="grow">
              <strong>{project.name}</strong>
              {project.notes && <p>{project.notes}</p>}
            </div>
            <label>
              <span className="sr">Status of {project.name}</span>
              <select value={project.status} disabled={action.busy} onChange={(e) => change(project, { status: e.target.value })}>
                <option value="active">Active</option>
                <option value="paused">Paused</option>
                <option value="done">Done</option>
              </select>
            </label>
            {canDelete && (
              <button className="quiet" disabled={action.busy} aria-label={`Delete ${project.name}`} onClick={() => remove(project)}>Delete</button>
            )}
          </li>
        ))}
      </ul>
      {data && (page > 1 || data.has_more) && (
        <div className="row">
          <button className="quiet" disabled={page === 1} onClick={() => setPage(page - 1)}>Newer</button>
          <span>Page {page}</span>
          <button className="quiet" disabled={!data.has_more} onClick={() => setPage(page + 1)}>Older</button>
        </div>
      )}
    </section>
  );
}
