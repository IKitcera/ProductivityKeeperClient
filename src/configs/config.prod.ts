export const Config = {
  name: "Prod",
  // the API runs next to the site, so take the host the page was opened on: a hardcoded
  // LAN address breaks as soon as the router hands the laptop a new one.
  // (the Windows app serves the site from keeper.localhost)
  apiUrl: `http://${location.hostname.endsWith('.localhost') ? 'localhost' : location.hostname}:8090`,
  publicKey:"BKdOA1uf0O7HDQAhMSLbGAuREAzyLdlDkwRpV-7yxJB5xZFwVyYjd0oPg3TErJRGhXhefqLzgwUFAVnmJGvRWT4",
  privateKey:"UzPGFhIyR3mI6k8POLKPwY_uUWy8bkHaNVe6J5wRLF4"
}
