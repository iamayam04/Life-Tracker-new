# LifeTracker IBM Db2 Database Backend

This backend connects the Online Tracker (LifeTracker) app to **IBM Db2 Database** (replacing SQL Server / SSMS).

## Setup Steps (IBM Db2)

1. **Create IBM Db2 Database (IBM Cloud):**
   - Go to [IBM Cloud Catalog - Db2](https://cloud.ibm.com/catalog/services/db2) and create a **Lite (Free)** or Standard instance.
   - Open your Db2 instance -> Go to **Service credentials** -> Click **New credential** -> Copy the `dsn` (or `connection` details: `hostname`, `port`, `username`, `password`, `database`).

2. **Add Credentials in `server/.env`:**
   - Either paste the full connection string into `IBM_DB_CONN_STRING`:
     ```env
     IBM_DB_CONN_STRING=DATABASE=bludb;HOSTNAME=xxx.databases.appdomain.cloud;PORT=32459;PROTOCOL=TCPIP;UID=xxx;PWD=xxx;Security=SSL;
     ```
   - Or fill the individual fields (`DB2_HOST`, `DB2_PORT`, `DB2_DATABASE`, `DB2_UID`, `DB2_PWD`, `DB2_SSL=true`).

3. **Database Tables (`schema.sql`):**
   - When `server.js` starts and connects to IBM Db2, it **automatically creates** the `USERS`, `HABITS`, and `REMINDERS` tables if they do not exist.
   - You can also manually run `server/schema.sql` in the IBM Db2 Console (**Run SQL**).

4. **Start the Server:**
   ```bash
   npm run local
   ```
   Or for public tunnel:
   ```bash
   npm start
   ```
