(function(){
    const isFilePage = window.location.protocol === "file:";
    const defaultBase = isFilePage ? "http://localhost:3000/api" : `${window.location.origin}/api`;
    const apiBase = isFilePage ? (localStorage.getItem("lifeTrackerApiBase") || defaultBase) : defaultBase;

    async function request(path, options = {}){
        const response = await fetch(`${apiBase}${path}`, {
            method: options.method || "GET",
            headers: {
                "Content-Type": "application/json",
                ...options.headers
            },
            body: options.body ? JSON.stringify(options.body) : undefined
        });

        const data = await response.json().catch(() => ({}));

        if(!response.ok){
            const error = new Error(data.message || "Database request failed.");
            error.status = response.status;
            error.data = data;
            throw error;
        }

        return data;
    }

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
        }
    };
})();
