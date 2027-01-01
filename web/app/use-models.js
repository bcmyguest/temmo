import { useEffect, useState } from "react";

// Model lists per harness from the models action; an empty object when it fails.
export function useModels(project) {
  const [models, setModels] = useState({});
  useEffect(() => {
    let live = true;
    fetch("/api/models", { method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify({ project }) })
      .then(response => response.ok ? response.json() : {}).catch(() => ({}))
      .then(list => { if (live && list && typeof list === "object" && !Array.isArray(list)) setModels(list); });
    return () => { live = false; };
  }, [project]);
  return models;
}
