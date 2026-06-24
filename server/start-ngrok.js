const { spawn } = require("child_process");
const path = require("path");
require("dotenv").config();

const port = Number(process.env.PORT || 3000);
const authtoken = process.env.NGROK_AUTHTOKEN;
const domain = process.env.NGROK_DOMAIN;

if (!authtoken || authtoken === "your_authtoken_here" || !domain || domain === "your_domain_here.ngrok-free.app") {
    console.error("\n========================================================");
    console.error("ERROR: NGROK_AUTHTOKEN or NGROK_DOMAIN is missing!");
    console.error("Please update your server/.env file with your ngrok credentials.");
    console.error("========================================================\n");
    process.exit(1);
}

const ngrokBinName = process.platform === "win32" ? "ngrok.exe" : "ngrok";
const ngrokBin = path.join(__dirname, "node_modules", "ngrok", "bin", ngrokBinName);

function startServer(){
    const child = spawn(process.execPath, ["server.js"], {
        cwd: __dirname,
        stdio: "inherit",
        env: { ...process.env, PORT: String(port) }
    });

    child.on("exit", (code) => {
        if (code !== 0) {
            console.log(`LifeTracker server stopped with code ${code}.`);
        }
        process.exit(code || 0);
    });

    return child;
}

function startNgrok(){
    console.log("Configuring ngrok authtoken using local binary...");
    const configProcess = spawn(ngrokBin, ["config", "add-authtoken", authtoken], {
        stdio: "inherit"
    });

    configProcess.on("exit", (code) => {
        if (code !== 0) {
            console.error("Failed to configure ngrok authtoken.");
            process.exit(code);
        }

        const urlArg = domain.startsWith("http") ? domain : `https://${domain}`;
        console.log(`Starting ngrok tunnel for port ${port} with URL ${urlArg}...`);
        
        const tunnelProcess = spawn(ngrokBin, ["http", String(port), "--url", urlArg], {
            stdio: "inherit"
        });

        tunnelProcess.on("exit", (tunnelCode) => {
            console.log(`ngrok tunnel stopped with code ${tunnelCode}`);
            process.exit(tunnelCode || 0);
        });
    });
}

startServer();
setTimeout(() => {
    startNgrok();
}, 2000);

