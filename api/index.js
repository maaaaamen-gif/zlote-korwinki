import { app, connectToDatabase } from "../server.js";

export default async function handler(request, response) {
  try {
    await connectToDatabase();
    return app(request, response);
  } catch (error) {
    console.error("Could not initialize the site API.", error);
    if (!response.headersSent) {
      return response.status(500).json({ error: "Nie udało się uruchomić API strony." });
    }
    return response.destroy(error);
  }
}
