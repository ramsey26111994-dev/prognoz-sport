import { hasOddsPapiApi, OddsPapiError, oddspapiAccount } from "../src/lib/oddspapi";

async function main() {
  if (!hasOddsPapiApi()) {
    console.error("ODDSPAPI_KEY is not set in the server environment");
    process.exitCode = 1;
    return;
  }
  const account = await oddspapiAccount();
  // oddspapiAccount deliberately strips api_key and all other raw fields.
  console.log(JSON.stringify(account, null, 2));
}

main().catch((error) => {
  // Do not print a fetch error: a URL can contain the apiKey query parameter.
  console.error(error instanceof OddsPapiError ? error.message : "OddsPapi account request failed");
  process.exitCode = 1;
});
