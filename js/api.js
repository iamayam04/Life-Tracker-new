(function(){
    const isFilePage = window.location.protocol === "file:";
    const isLocalStaticServer = (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1") && window.location.port && window.location.port !== "3000";
    const defaultBase = (isFilePage || isLocalStaticServer)
        ? "http://localhost:3000/api"
        : `${window.location.origin}/api`;
    const apiBase = isFilePage ? (localStorage.getItem("lifeTrackerApiBase") || defaultBase) : defaultBase;

    const AUTH_TOKEN_KEY = "lifeTrackerAuthToken";

    function getAuthToken(){
        return localStorage.getItem(AUTH_TOKEN_KEY) || "";
    }

    function setAuthToken(token){
        if (token) {
            localStorage.setItem(AUTH_TOKEN_KEY, token);
        } else {
            localStorage.removeItem(AUTH_TOKEN_KEY);
        }
    }

    async function request(path, options = {}){
        const token = getAuthToken();
        const headers = {
            "Content-Type": "application/json",
            ...options.headers
        };
        if (token && !headers.Authorization) {
            headers.Authorization = `Bearer ${token}`;
        }

        const response = await fetch(`${apiBase}${path}`, {
            method: options.method || "GET",
            headers,
            body: options.body ? JSON.stringify(options.body) : undefined
        });

        const data = await response.json().catch(() => ({}));

        if(!response.ok){
            const error = new Error(data.message || "Database request failed.");
            error.status = response.status;
            error.code = data.code || "";
            error.data = data;
            throw error;
        }

        return data;
    }

    async function syncLocalAccountToCloudant() {
        try {
            const rawCurrent = localStorage.getItem("currentUser");
            const rawSaved = localStorage.getItem("lifeTrackerUser");
            const currentObj = rawCurrent ? JSON.parse(rawCurrent) : null;
            const savedObj = rawSaved ? JSON.parse(rawSaved) : null;
            const localUser = { ...(savedObj || {}), ...(currentObj || {}) };

            if (!localUser || !localUser.userId || !localUser.name) return;

            await request(`/users/${encodeURIComponent(localUser.userId)}`, {
                method: "PATCH",
                body: {
                    name: localUser.name,
                    phone: localUser.phone || "",
                    password: localUser.password || undefined,
                    age: localUser.age || "",
                    theme: localUser.theme || "royal-purple",
                    xp: localUser.xp || 0,
                    coins: localUser.coins || 0,
                    streak: localUser.streak || 0,
                    profilePhoto: localStorage.getItem(`profilePhoto_${localUser.userId}`) || localUser.profilePhoto || ""
                }
            });

            const localHabitsRaw = localStorage.getItem(`lifeTrackerHabits_${localUser.userId}`);
            if (localHabitsRaw) {
                const localHabits = JSON.parse(localHabitsRaw);
                if (Array.isArray(localHabits) && localHabits.length > 0) {
                    await request(`/users/${encodeURIComponent(localUser.userId)}/habits`, {
                        method: "PUT",
                        body: { habits: localHabits }
                    });
                }
            }

            const localRemindersRaw = localStorage.getItem(`lifeTrackerReminders_${localUser.userId}`);
            if (localRemindersRaw) {
                const localReminders = JSON.parse(localRemindersRaw);
                if (Array.isArray(localReminders) && localReminders.length > 0) {
                    await request(`/users/${encodeURIComponent(localUser.userId)}/reminders`, {
                        method: "PUT",
                        body: { reminders: localReminders }
                    });
                }
            }
        } catch (err) {
            console.warn("Auto-sync to IBM Cloudant notice:", err.message);
        }
    }

    // Auto-sync disabled so deleted old localStorage accounts are not re-uploaded to IBM Cloudant

    window.lifeTrackerApi = {
        apiBase,
        async health(){
            return request("/health");
        },
        async register(user){
            return request("/register", { method: "POST", body: user });
        },
        async login(username, password){
            return request("/login", { method: "POST", body: { username, password } });
        },
        async verifyLoginOtp(userId, otp){
            return request("/login/verify", { method: "POST", body: { userId, otp } });
        },
        async requestPasswordChangeOtp(userId){
            return request(`/users/${encodeURIComponent(userId)}/request-password-change-otp`, { method: "POST" });
        },
        async confirmPasswordChange(userId, password, otp){
            return request(`/users/${encodeURIComponent(userId)}/confirm-password-change`, { method: "POST", body: { password, otp } });
        },
        async requestPasswordReset(phone){
            return request("/request-reset", { method: "POST", body: { phone } });
        },
        async resetPassword(phone, otp, newPassword){
            return request("/reset-password", { method: "POST", body: { phone, otp, newPassword } });
        },
        async getHabits(userId){
            return request(`/users/${encodeURIComponent(userId)}/habits`);
        },
        async saveHabits(userId, habits){
            return request(`/users/${encodeURIComponent(userId)}/habits`, {
                method: "PUT",
                body: { habits }
            });
        },
        async updateUser(userId, updates){
            return request(`/users/${encodeURIComponent(userId)}`, {
                method: "PATCH",
                body: updates
            });
        },
        async getReminders(userId){
            return request(`/users/${encodeURIComponent(userId)}/reminders`);
        },
        async saveReminders(userId, reminders){
            return request(`/users/${encodeURIComponent(userId)}/reminders`, {
                method: "PUT",
                body: { reminders }
            });
        },
        async getUser(userId){
            return request(`/users/${encodeURIComponent(userId)}`);
        },
        getAuthToken,
        setAuthToken,
        clearAuthToken(){
            setAuthToken("");
        },
        async getTasks(userId){
            return request(`/users/${encodeURIComponent(userId)}/tasks`);
        },
        async createTask(userId, task){
            return request(`/users/${encodeURIComponent(userId)}/tasks`, {
                method: "POST",
                body: task
            });
        },
        async updateTask(userId, taskId, updates){
            return request(`/users/${encodeURIComponent(userId)}/tasks/${encodeURIComponent(taskId)}`, {
                method: "PATCH",
                body: updates
            });
        },
        async deleteTask(userId, taskId){
            return request(`/users/${encodeURIComponent(userId)}/tasks/${encodeURIComponent(taskId)}`, {
                method: "DELETE"
            });
        },
        async getGoals(userId){
            return request(`/users/${encodeURIComponent(userId)}/goals`);
        },
        async createGoal(userId, goal){
            return request(`/users/${encodeURIComponent(userId)}/goals`, {
                method: "POST",
                body: goal
            });
        },
        async tathasthuStatus(){
            return request("/tathasthu/status");
        },
        async tathasthuChat(payload){
            return request("/tathasthu/chat", {
                method: "POST",
                body: payload
            });
        },
        async tathasthuConfirmAction(confirmationId){
            return request("/tathasthu/confirm-action", {
                method: "POST",
                body: { confirmationId }
            });
        },
        async tathasthuCancelAction(confirmationId){
            return request("/tathasthu/cancel-action", {
                method: "POST",
                body: { confirmationId }
            });
        },
        async tathasthuBriefing(refresh = false){
            return request(`/tathasthu/briefing${refresh ? "?refresh=1" : ""}`);
        },
        async tathasthuGetMemory(){
            return request("/tathasthu/memory");
        },
        async tathasthuUpdateMemory(updates){
            return request("/tathasthu/memory", {
                method: "PUT",
                body: updates
            });
        },
        async tathasthuClearMemory(){
            return request("/tathasthu/memory", {
                method: "DELETE"
            });
        }
    };
})();
