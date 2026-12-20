import { app, connectToDatabase } from "../server.js";

function restoreApiPath(request) {
  const url = new URL(request.url, `https://${request.headers.host || "localhost"}`);
  const apiPath = url.searchParams.get("__korwinki_path");
  if (apiPath === null) return;

  url.searchParams.delete("__korwinki_path");
  request.url = `/api/${apiPath}${url.search}`;
}

export default async function handler(request, response) {
  try {
    await connectToDatabase();
    restoreApiPath(request);
    return app(request, response);
  } catch (error) {
    console.error("Could not initialize the site API.", error);
    if (!response.headersSent) {
      return response.status(500).json({ error: "Nie udało się uruchomić API strony." });
    }
    return response.destroy(error);
  }
}
