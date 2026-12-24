const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const IST_TIME_ZONE = "Asia/Kolkata";
let selectedDate = getIstDate();
let currentDay = getDayName(selectedDate);
let isViewingLiveDate = true;
let currentUser = JSON.parse(localStorage.getItem("currentUser"));

if (!currentUser && new URLSearchParams(window.location.search).get("demo") === "1") {
    currentUser = {
        userId: "LT-6102-8841",
        name: "Rohan Sharma",
        phone: "9811223344",
        age: 22,
        xp: 145,
        coins: 290,
        streak: 5,
        rank: "Pro Tracker",
        theme: "royal-purple"
    };
    localStorage.setItem("currentUser", JSON.stringify(currentUser));
    localStorage.setItem(`lifeTrackerHabits_${currentUser.userId}`, JSON.stringify([
        { id: "h1", name: "Morning Workout & Yoga (45 min)", days: { Mon: true, Tue: true, Wed: true, Thu: true, Fri: true, Sat: true, Sun: false } },
        { id: "h2", name: "DSA & Coding Practice (2 hrs)", days: { Mon: true, Tue: true, Wed: true, Thu: false, Fri: true, Sat: true, Sun: true } },
        { id: "h3", name: "Drink 3L Water Daily", days: { Mon: true, Tue: true, Wed: true, Thu: true, Fri: true, Sat: true, Sun: true } },
        { id: "h4", name: "Read Technical Book (30 min)", days: { Mon: true, Tue: false, Wed: true, Thu: true, Fri: true, Sat: false, Sun: true } }
    ]));
    localStorage.setItem(`lifeTrackerReminders_${currentUser.userId}`, JSON.stringify([
        { id: "r1", text: "Morning Coding Session", time: "07:30 AM" },
        { id: "r2", text: "Drink Water & Stretch", time: "01:00 PM" },
        { id: "r3", text: "Review Daily Habit Goals", time: "09:30 PM" }
    ]));
}

if(!currentUser){
    alert("Please login first.");
    window.location.href = "login.html";
    throw new Error("Login required");
}

const userKey = `lifeTrackerHabits_${currentUser.userId}`;
const profilePhotoKey = `profilePhoto_${currentUser.userId}`;
let habits = JSON.parse(localStorage.getItem(userKey)) || [];
let habitSyncTimer;
let profileSyncTimer;

const remindersKey = `lifeTrackerReminders_${currentUser.userId}`;
let reminders = JSON.parse(localStorage.getItem(remindersKey)) || [];
let reminderSyncTimer;
let lastFiredReminderMinute = "";

const displayName = document.getElementById("displayName");
const displayUserId = document.getElementById("displayUserId");
const dashboardVideo = document.getElementById("dashboardVideo");
const dashboardVideoSource = document.getElementById("dashboardVideoSource");
const displayAge = document.getElementById("displayAge");
const xpValue = document.getElementById("xpValue");
const coinsValue = document.getElementById("coinsValue");
const streakValue = document.getElementById("streakValue");
const currentDate = document.getElementById("currentDate");
const currentDayLabel = document.getElementById("currentDay");
const greetingText = document.getElementById("greetingText");
const dateEditBtn = document.getElementById("dateEditBtn");
const dateEditor = document.getElementById("dateEditor");
const dateInput = document.getElementById("dateInput");
const confirmDateBtn = document.getElementById("confirmDateBtn");
const overallProgress = document.getElementById("overallProgress");
const currentStreak = document.getElementById("currentStreak");
const completedToday = document.getElementById("completedToday");
const totalHabits = document.getElementById("totalHabits");
const habitInput = document.getElementById("habitInput");
const addHabitBtn = document.getElementById("addHabitBtn");
const habitBody = document.getElementById("habitBody");
const habitGraph = document.getElementById("habitGraph");
const lineChart = document.getElementById("lineChart");
const logoutBtn = document.getElementById("logoutBtn");
const uploadInput = document.getElementById("photoUpload");
const profileImage = document.getElementById("profileImage");
const profileMenuBtn = document.getElementById("profileMenuBtn");
const profileMenu = document.getElementById("profileMenu");
const themeSelect = document.getElementById("themeSelect");
const newUsername = document.getElementById("newUsername");
const saveUsernameBtn = document.getElementById("saveUsernameBtn");
const newAge = document.getElementById("newAge");
const saveAgeBtn = document.getElementById("saveAgeBtn");
const newUserPassword = document.getElementById("newUserPassword");
const savePasswordBtn = document.getElementById("savePasswordBtn");
const openUsernameBtn = document.getElementById("openUsernameBtn");
const openAgeBtn = document.getElementById("openAgeBtn");
const openPasswordBtn = document.getElementById("openPasswordBtn");
const usernameEditor = document.getElementById("usernameEditor");
const ageEditor = document.getElementById("ageEditor");
const passwordEditor = document.getElementById("passwordEditor");

const themeVideos = {
    "royal-purple": "assets/image/purple.mp4",
    "ocean-blue": "assets/image/blue ocean.mp4",
    "ruby-red": "assets/image/ruby red.mp4",
    "golden-yellow": "assets/image/yellow.mp4",
    "emerald-glow": "assets/image/emerald.mp4"
};

function getIstDate(){
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: IST_TIME_ZONE,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).formatToParts(new Date());
    const year = parts.find((part) => part.type === "year").value;
    const month = parts.find((part) => part.type === "month").value;
    const day = parts.find((part) => part.type === "day").value;

    return new Date(`${year}-${month}-${day}T00:00:00`);
}

function getDayName(date){
    return date.toLocaleDateString("en-US", { weekday: "short", timeZone: IST_TIME_ZONE });
}

function getDateKey(date){
    return date.toLocaleDateString("en-CA", { timeZone: IST_TIME_ZONE });
}

function formatDateForInput(date){
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");

    return `${year}-${month}-${day}`;
}

function createDateFromInput(value){
    return new Date(`${value}T00:00:00`);
}


function showLiveDate(){
    selectedDate = getIstDate();
    currentDay = getDayName(selectedDate);
    isViewingLiveDate = true;
    refreshDateDrivenViews();
}

function useSelectedDate(date, shouldTrackLiveDate){
    selectedDate = date;
    currentDay = getDayName(selectedDate);
    isViewingLiveDate = shouldTrackLiveDate;
    refreshDateDrivenViews();
}

function refreshDateDrivenViews(){
    setupDate();
    renderHabits();
}
function saveCurrentUser(){
    localStorage.setItem("currentUser", JSON.stringify(currentUser));
    localStorage.setItem("lifeTrackerUser", JSON.stringify(currentUser));
    queueProfileSync();
}

function queueProfileSync(){
    if(!window.lifeTrackerApi || !currentUser.userId){
        return;
    }

    window.clearTimeout(profileSyncTimer);
    profileSyncTimer = window.setTimeout(async () => {
        try{
            const result = await window.lifeTrackerApi.updateUser(currentUser.userId, {
                name: currentUser.name,
                age: currentUser.age || "",
                theme: currentUser.theme,
                xp: currentUser.xp || 0,
                coins: currentUser.coins || 0,
                streak: currentUser.streak || 0,
                profilePhoto: localStorage.getItem(profilePhotoKey) || ""
            });

            currentUser = { ...currentUser, ...result.user };
            localStorage.setItem("currentUser", JSON.stringify(currentUser));
            localStorage.setItem("lifeTrackerUser", JSON.stringify(currentUser));
        }
        catch(error){
            console.warn("Profile database sync failed.", error);
        }
    }, 400);
}

function saveHabits(){
    localStorage.setItem(userKey, JSON.stringify(habits));
    queueHabitSync();
}

function queueHabitSync(){
    if(!window.lifeTrackerApi || !currentUser.userId){
        return;
    }

    window.clearTimeout(habitSyncTimer);
    habitSyncTimer = window.setTimeout(async () => {
        try{
            await window.lifeTrackerApi.saveHabits(currentUser.userId, habits);
        }
        catch(error){
            console.warn("Habit database sync failed.", error);
        }
    }, 350);
}

async function loadHabitsFromDatabase(){
    if(!window.lifeTrackerApi || !currentUser.userId){
        return;
    }

    try{
        const result = await window.lifeTrackerApi.getHabits(currentUser.userId);
        const databaseHabits = Array.isArray(result.habits) ? result.habits : [];

        if(databaseHabits.length > 0 || habits.length === 0){
            habits = databaseHabits;
            localStorage.setItem(userKey, JSON.stringify(habits));
            renderHabits();
        }
        else{
            queueHabitSync();
        }
    }
    catch(error){
        console.warn("Habit database load failed. Local data is still available.", error);
    }
}

function applyTheme(){
    const selectedTheme = themeVideos[currentUser.theme] ? currentUser.theme : "royal-purple";
    currentUser.theme = selectedTheme;
    saveCurrentUser();
    document.body.className = document.body.className
        .split(" ")
        .filter((className) => !className.startsWith("theme-"))
        .join(" ");
    document.body.classList.add(`theme-${selectedTheme}`);
    themeSelect.value = selectedTheme;
    updateDashboardVideo(selectedTheme);
}

function updateDashboardVideo(theme){
    if(!dashboardVideo || !dashboardVideoSource){
        return;
    }

    const videoSource = themeVideos[theme] || themeVideos["royal-purple"];
    const currentSource = dashboardVideoSource.getAttribute("src");

    if(currentSource === videoSource){
        return;
    }

    dashboardVideoSource.setAttribute("src", videoSource);
    dashboardVideo.load();
    dashboardVideo.play().catch(() => {});
}

function setupUserProfile(){
    displayName.textContent = currentUser.name;
    if(displayUserId){
        displayUserId.textContent = currentUser.userId;
    }
    if(displayAge){
        displayAge.textContent = currentUser.age ? `Age: ${currentUser.age}` : "Age: Not set";
    }
    greetingText.textContent = `Hey, ${currentUser.name}`;
    newUsername.value = currentUser.name;
    newAge.value = currentUser.age || "";
}

function setupDate(){
    currentDay = getDayName(selectedDate);
    currentDate.textContent = selectedDate.toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "long",
        year: "numeric",
        timeZone: IST_TIME_ZONE
    });
    currentDayLabel.textContent = currentDay;
    dateInput.value = formatDateForInput(selectedDate);

    document.querySelectorAll("th[data-day]").forEach((header) => {
        header.classList.toggle("current-day-header", header.dataset.day === currentDay);
    });
}

function createEmptyDays(){
    return days.reduce((result, day) => {
        result[day] = false;
        return result;
    }, {});
}

function getCompletedCount(habit){
    return days.filter((day) => habit.days[day]).length;
}

function getDayCompletedCount(day){
    return habits.filter((habit) => habit.days[day]).length;
}

function calculateStreak(){
    const currentIndex = days.indexOf(currentDay);
    let streak = 0;

    for(let index = currentIndex; index >= 0; index--){
        if(habits.length > 0 && getDayCompletedCount(days[index]) > 0){
            streak++;
        }
        else{
            break;
        }
    }

    return streak;
}

function updateStats(){
    const totalPossible = habits.length * days.length;
    const totalCompleted = habits.reduce((sum, habit) => sum + getCompletedCount(habit), 0);
    const progress = totalPossible === 0 ? 0 : Math.round((totalCompleted / totalPossible) * 100);
    const todayCompleted = getDayCompletedCount(currentDay);
    const streak = calculateStreak();

    currentUser.xp = totalCompleted * 5;
    currentUser.coins = totalCompleted * 10;
    currentUser.streak = streak;

    xpValue.textContent = currentUser.xp;
    coinsValue.textContent = currentUser.coins;
    streakValue.textContent = currentUser.streak;
    overallProgress.textContent = `${progress}%`;
    currentStreak.textContent = streak;
    completedToday.textContent = todayCompleted;
    totalHabits.textContent = habits.length;

    saveCurrentUser();
}

function getDayPercent(day){
    const completed = getDayCompletedCount(day);
    return habits.length === 0 ? 0 : Math.round((completed / habits.length) * 100);
}

function renderLineChart(){
    const width = 700;
    const height = 180;
    const paddingX = 34;
    const paddingY = 24;
    const usableWidth = width - (paddingX * 2);
    const usableHeight = height - (paddingY * 2);
    const points = days.map((day, index) => {
        const x = paddingX + ((usableWidth / (days.length - 1)) * index);
        const y = height - paddingY - ((getDayPercent(day) / 100) * usableHeight);
        return { day, x, y, percent: getDayPercent(day) };
    });
    const pathData = points.map((point, index) => `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`).join(" ");
    const areaData = `${pathData} L ${width - paddingX} ${height - paddingY} L ${paddingX} ${height - paddingY} Z`;

    lineChart.innerHTML = `
        <path class="line-area" d="${areaData}"></path>
        <path class="trend-line" d="${pathData}"></path>
        ${points.map((point) => `
            <g class="trend-point ${point.day === currentDay ? "active-trend-point" : ""}">
                <circle cx="${point.x}" cy="${point.y}" r="6"></circle>
                <text x="${point.x}" y="${height - 6}" text-anchor="middle">${point.day}</text>
                <text x="${point.x}" y="${Math.max(14, point.y - 12)}" text-anchor="middle">${point.percent}%</text>
            </g>
        `).join("")}
    `;
}

function renderGraph(){
    habitGraph.innerHTML = "";

    days.forEach((day) => {
        const completed = getDayCompletedCount(day);
        const percent = getDayPercent(day);
        const item = document.createElement("div");

        item.className = "graph-day";
        if(day === currentDay){
            item.classList.add("active-graph-day");
        }

        item.innerHTML = `
            <div class="bar-wrap">
                <div class="bar-fill" style="height:${percent}%"></div>
            </div>
            <strong>${day}</strong>
            <small>${percent}% (${completed}/${habits.length})</small>
        `;

        habitGraph.appendChild(item);
    });

    renderLineChart();
}

function renderHabits(){
    habitBody.innerHTML = "";

    if(habits.length === 0){
        const row = document.createElement("tr");
        row.innerHTML = `<td colspan="9" class="empty-state">No habits added yet.</td>`;
        habitBody.appendChild(row);
        updateStats();
        renderGraph();
        return;
    }

    habits.forEach((habit) => {
        const row = document.createElement("tr");
        const habitName = document.createElement("td");
        habitName.className = "habit-name-cell";
        const habitTitle = document.createElement("span");
        habitTitle.textContent = habit.name;
        const deleteBtn = document.createElement("button");
        deleteBtn.type = "button";
        deleteBtn.className = "delete-habit-btn";
        deleteBtn.innerHTML = "&times;";
        deleteBtn.title = "Delete habit";
        deleteBtn.setAttribute("aria-label", `Delete ${habit.name}`);
        deleteBtn.addEventListener("click", () => {
            if(confirm("You want to delete your habit?")){
                habits = habits.filter((savedHabit) => savedHabit.id !== habit.id);
                saveHabits();
                renderHabits();
            }
        });
        habitName.appendChild(habitTitle);
        habitName.appendChild(deleteBtn);
        row.appendChild(habitName);

        days.forEach((day) => {
            const cell = document.createElement("td");
            const button = document.createElement("button");

            button.type = "button";
            button.className = "tick-btn";
            button.innerHTML = habit.days[day] ? "&check;" : "";
            button.setAttribute("aria-label", `${habit.name} ${day}`);
            button.title = habit.days[day] ? "Completed" : "Mark complete";

            if(habit.days[day]){
                button.classList.add("completed");
            }

            if(day === currentDay){
                cell.classList.add("current-day-cell");
            }

            button.addEventListener("click", () => {
                habit.days[day] = !habit.days[day];
                saveHabits();
                renderHabits();
            });

            cell.appendChild(button);
            row.appendChild(cell);
        });

        const percentCell = document.createElement("td");
        percentCell.textContent = `${Math.round((getCompletedCount(habit) / days.length) * 100)}%`;
        row.appendChild(percentCell);
        habitBody.appendChild(row);
    });

    updateStats();
    renderGraph();
}

function addHabit(){
    const name = habitInput.value.trim();

    if(name === ""){
        alert("Please enter a habit name.");
        return;
    }

    habits.push({
        id: Date.now().toString(),
        name: name,
        days: createEmptyDays()
    });

    habitInput.value = "";
    saveHabits();
    renderHabits();
}

function logout(){
    localStorage.removeItem("currentUser");
    if (window.lifeTrackerApi && typeof window.lifeTrackerApi.clearAuthToken === "function") {
        window.lifeTrackerApi.clearAuthToken();
    }
    window.location.href = "login.html";
}

dateEditBtn.addEventListener("click", () => {
    dateInput.value = formatDateForInput(selectedDate);
    dateEditor.classList.toggle("hidden-panel");
});

function applyDateInput(){
    if(!dateInput.value){
        alert("Please select or type a date.");
        return;
    }

    const newDate = createDateFromInput(dateInput.value);
    useSelectedDate(newDate, getDateKey(newDate) === getDateKey(getIstDate()));
}

dateInput.addEventListener("change", applyDateInput);

confirmDateBtn.addEventListener("click", () => {
    applyDateInput();
    dateEditor.classList.add("hidden-panel");
});

setInterval(() => {
    const istToday = getIstDate();

    if(isViewingLiveDate && getDateKey(istToday) !== getDateKey(selectedDate)){
        showLiveDate();
    }
}, 60000);

addHabitBtn.addEventListener("click", addHabit);
habitInput.addEventListener("keypress", (event) => {
    if(event.key === "Enter"){
        addHabit();
    }
});

profileMenuBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    profileMenu.classList.toggle("hidden-panel");
});

profileMenu.addEventListener("click", (event) => {
    event.stopPropagation();
});

document.addEventListener("click", () => {
    profileMenu.classList.add("hidden-panel");
});

function toggleFieldEditor(editor){
    [usernameEditor, ageEditor, passwordEditor].forEach((fieldEditor) => {
        if(fieldEditor && fieldEditor !== editor){
            fieldEditor.classList.add("hidden-panel");
        }
    });

    if(editor){
        editor.classList.toggle("hidden-panel");
        const input = editor.querySelector("input");

        if(input && !editor.classList.contains("hidden-panel")){
            input.focus();
        }

        if (editor === passwordEditor && editor.classList.contains("hidden-panel")) {
            newUserPassword.value = "";
            const passwordChangeOtp = document.getElementById("passwordChangeOtp");
            const passwordChangeOtpGroup = document.getElementById("passwordChangeOtpGroup");
            const generatePasswordOtpBtn = document.getElementById("generatePasswordOtpBtn");
            if (passwordChangeOtp) passwordChangeOtp.value = "";
            if (passwordChangeOtpGroup) passwordChangeOtpGroup.classList.add("hidden-panel");
            if (savePasswordBtn) savePasswordBtn.classList.add("hidden-panel");
            if (generatePasswordOtpBtn) generatePasswordOtpBtn.classList.remove("hidden-panel");
            localChangePasswordOtp = "";
        }
    }
}

openUsernameBtn.addEventListener("click", () => toggleFieldEditor(usernameEditor));
openAgeBtn.addEventListener("click", () => toggleFieldEditor(ageEditor));
openPasswordBtn.addEventListener("click", () => toggleFieldEditor(passwordEditor));

themeSelect.addEventListener("change", () => {
    currentUser.theme = themeSelect.value;
    saveCurrentUser();
    applyTheme();
});

saveUsernameBtn.addEventListener("click", () => {
    const name = newUsername.value.trim();

    if(name === ""){
        alert("Please enter a username.");
        return;
    }

    currentUser.name = name;
    saveCurrentUser();
    setupUserProfile();
    usernameEditor.classList.add("hidden-panel");
    alert("Username changed.");
});

saveAgeBtn.addEventListener("click", () => {
    const age = Number(newAge.value);

    if(!Number.isInteger(age) || age < 1 || age > 120){
        alert("Please enter a valid age between 1 and 120.");
        return;
    }

    currentUser.age = age;
    saveCurrentUser();
    setupUserProfile();
    ageEditor.classList.add("hidden-panel");
    alert("Age changed.");
});
const generatePasswordOtpBtn = document.getElementById("generatePasswordOtpBtn");
const passwordChangeOtpGroup = document.getElementById("passwordChangeOtpGroup");
const passwordChangeOtp = document.getElementById("passwordChangeOtp");

let localChangePasswordOtp = "";

if (generatePasswordOtpBtn) {
    generatePasswordOtpBtn.addEventListener("click", async () => {
        const password = newUserPassword.value;
        if(password.length < 4){
            alert("Password must be at least 4 characters.");
            return;
        }

        try{
            if (window.lifeTrackerApi && currentUser.userId) {
                const result = await window.lifeTrackerApi.requestPasswordChangeOtp(currentUser.userId);
                passwordChangeOtpGroup.classList.remove("hidden-panel");
                savePasswordBtn.classList.remove("hidden-panel");
                generatePasswordOtpBtn.classList.add("hidden-panel");
                if (result.devOtp) {
                    document.getElementById("passwordChangeOtpText").textContent = result.devOtp;
                    document.getElementById("passwordChangeOtpDisplayContainer").classList.remove("hidden-panel");
                }
                return;
            }
        }
        catch(error){
            console.warn("Database OTP generate failed, trying local fallback.", error);
        }

        // Local fallback
        localChangePasswordOtp = String(Math.floor(1000 + Math.random() * 9000));
        passwordChangeOtpGroup.classList.remove("hidden-panel");
        savePasswordBtn.classList.remove("hidden-panel");
        generatePasswordOtpBtn.classList.add("hidden-panel");
        document.getElementById("passwordChangeOtpText").textContent = localChangePasswordOtp;
        document.getElementById("passwordChangeOtpDisplayContainer").classList.remove("hidden-panel");
    });
}

savePasswordBtn.addEventListener("click", async () => {
    const password = newUserPassword.value;
    const otp = passwordChangeOtp ? passwordChangeOtp.value.trim() : "";

    if(password.length < 4){
        alert("Password must be at least 4 characters.");
        return;
    }
    if (!otp) {
        alert("Please enter OTP.");
        return;
    }

    if (localChangePasswordOtp) {
        if (otp === localChangePasswordOtp) {
            currentUser.password = password;
            saveCurrentUser();
            const savedUser = JSON.parse(localStorage.getItem("lifeTrackerUser"));
            if(savedUser && savedUser.userId === currentUser.userId){
                savedUser.password = password;
                localStorage.setItem("lifeTrackerUser", JSON.stringify(savedUser));
            }

            newUserPassword.value = "";
            if (passwordChangeOtp) passwordChangeOtp.value = "";
            document.getElementById("passwordChangeOtpDisplayContainer").classList.add("hidden-panel");
            document.getElementById("passwordChangeOtpText").textContent = "";
            passwordChangeOtpGroup.classList.add("hidden-panel");
            savePasswordBtn.classList.add("hidden-panel");
            generatePasswordOtpBtn.classList.remove("hidden-panel");
            localChangePasswordOtp = "";
            passwordEditor.classList.add("hidden-panel");
            alert("Password changed successfully.");
        } else {
            alert("Invalid OTP");
        }
        return;
    }

    try {
        if (window.lifeTrackerApi && currentUser.userId) {
            await window.lifeTrackerApi.confirmPasswordChange(currentUser.userId, password, otp);
            currentUser.password = password;
            saveCurrentUser();
            const savedUser = JSON.parse(localStorage.getItem("lifeTrackerUser"));
            if(savedUser && savedUser.userId === currentUser.userId){
                savedUser.password = password;
                localStorage.setItem("lifeTrackerUser", JSON.stringify(savedUser));
            }

            newUserPassword.value = "";
            if (passwordChangeOtp) passwordChangeOtp.value = "";
            document.getElementById("passwordChangeOtpDisplayContainer").classList.add("hidden-panel");
            document.getElementById("passwordChangeOtpText").textContent = "";
            passwordChangeOtpGroup.classList.add("hidden-panel");
            savePasswordBtn.classList.add("hidden-panel");
            generatePasswordOtpBtn.classList.remove("hidden-panel");
            passwordEditor.classList.add("hidden-panel");
            alert("Password changed successfully.");
        }
    } catch (error) {
        alert(error.message || "Failed to change password. Invalid or expired OTP.");
    }
});

logoutBtn.addEventListener("click", logout);

const savedImage = localStorage.getItem(profilePhotoKey);
const oldGlobalImage = localStorage.getItem("profilePhoto");

if(savedImage){
    profileImage.src = savedImage;
}
else if(currentUser.profilePhoto){
    profileImage.src = currentUser.profilePhoto;
    localStorage.setItem(profilePhotoKey, currentUser.profilePhoto);
}
else if(oldGlobalImage){
    profileImage.src = oldGlobalImage;
    localStorage.setItem(profilePhotoKey, oldGlobalImage);
    localStorage.removeItem("profilePhoto");
}

uploadInput.addEventListener("change", function(){
    const file = this.files[0];

    if(file){
        const reader = new FileReader();

        reader.onload = function(e){
            profileImage.src = e.target.result;
            localStorage.setItem(profilePhotoKey, e.target.result);
            currentUser.profilePhoto = e.target.result;
            saveCurrentUser();
        };

        reader.readAsDataURL(file);
    }
});

applyTheme();
setupUserProfile();
setupDate();
renderHabits();
loadHabitsFromDatabase();

// === REMINDERS FEATURE ===
const reminderInput = document.getElementById("reminderInput");
const reminderHourSelect = document.getElementById("reminderHourSelect");
const reminderMinuteSelect = document.getElementById("reminderMinuteSelect");
const reminderAmpmSelect = document.getElementById("reminderAmpmSelect");
const addReminderBtn = document.getElementById("addReminderBtn");
const reminderBody = document.getElementById("reminderBody");
const toastContainer = document.getElementById("toastContainer");

if (reminderMinuteSelect) {
    for (let i = 0; i < 60; i++) {
        const val = String(i).padStart(2, "0");
        const opt = document.createElement("option");
        opt.value = val;
        opt.textContent = val;
        reminderMinuteSelect.appendChild(opt);
    }
}

function setCurrentTimeInPicker() {
    const now = new Date();
    let hours24 = now.getHours();
    let minutes = now.getMinutes();

    let ampm = hours24 >= 12 ? "PM" : "AM";
    let hours12 = hours24 % 12;
    hours12 = hours12 ? hours12 : 12;

    const hrVal = String(hours12).padStart(2, "0");
    const minVal = String(minutes).padStart(2, "0");

    if (reminderHourSelect) reminderHourSelect.value = hrVal;
    if (reminderMinuteSelect) reminderMinuteSelect.value = minVal;
    if (reminderAmpmSelect) reminderAmpmSelect.value = ampm;
}

setCurrentTimeInPicker();

function getLocalDateString(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

function getLocalTimeString(date = new Date()) {
    const hours = String(date.getHours()).padStart(2, "0");
    const minutes = String(date.getMinutes()).padStart(2, "0");
    return `${hours}:${minutes}`;
}

function formatReminderDateTime(timeStr) {
    if (!timeStr) return "";
    
    // Check if it matches YYYY-MM-DD HH:MM
    if (timeStr.length === 16 && timeStr.includes(" ")) {
        const [datePart, timePart] = timeStr.split(" ");
        const formattedDate = formatDateString(datePart);
        const formattedTime = formatTime12h(timePart);
        return `${formattedDate}, ${formattedTime}`;
    }
    // Check if it's Date only (YYYY-MM-DD)
    else if (timeStr.length === 10 && timeStr.includes("-")) {
        return formatDateString(timeStr);
    }
    // Otherwise it's Time only (HH:MM)
    else {
        return `${formatTime12h(timeStr)} (Daily)`;
    }
}

function formatDateString(dateStr) {
    const [year, month, day] = dateStr.split("-");
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const monthName = months[parseInt(month, 10) - 1];
    return `${day}-${monthName}-${year}`;
}

function formatTime12h(time24h) {
    if (!time24h) return "";
    const [hoursStr, minutesStr] = time24h.split(":");
    let hours = parseInt(hoursStr, 10);
    const minutes = minutesStr;
    const ampm = hours >= 12 ? "PM" : "AM";
    hours = hours % 12;
    hours = hours ? hours : 12; // hour '0' should be '12'
    const formattedHours = hours < 10 ? "0" + hours : hours;
    return `${formattedHours}:${minutes} ${ampm}`;
}

function renderReminders() {
    if (!reminderBody) return;
    reminderBody.innerHTML = "";

    if (reminders.length === 0) {
        const row = document.createElement("tr");
        row.innerHTML = `<td colspan="3" class="empty-state">No reminders set.</td>`;
        reminderBody.appendChild(row);
        return;
    }

    reminders.forEach((reminder) => {
        const row = document.createElement("tr");

        const textCell = document.createElement("td");
        textCell.className = "reminder-text-cell";
        textCell.textContent = reminder.text;
        row.appendChild(textCell);

        const timeCell = document.createElement("td");
        timeCell.className = "reminder-time-cell";
        timeCell.textContent = formatReminderDateTime(reminder.time);
        row.appendChild(timeCell);

        const actionCell = document.createElement("td");
        const deleteBtn = document.createElement("button");
        deleteBtn.type = "button";
        deleteBtn.className = "delete-reminder-btn";
        deleteBtn.innerHTML = "&times;";
        deleteBtn.title = "Delete reminder";
        deleteBtn.addEventListener("click", () => {
            if (confirm("Do you want to delete this reminder?")) {
                deleteReminder(reminder.id);
            }
        });
        actionCell.appendChild(deleteBtn);
        row.appendChild(actionCell);

        reminderBody.appendChild(row);
    });
}

function saveReminders() {
    localStorage.setItem(remindersKey, JSON.stringify(reminders));
    queueReminderSync();
}

function queueReminderSync() {
    if (!window.lifeTrackerApi || !currentUser.userId) {
        return;
    }

    window.clearTimeout(reminderSyncTimer);
    reminderSyncTimer = window.setTimeout(async () => {
        try {
            await window.lifeTrackerApi.saveReminders(currentUser.userId, reminders);
        } catch (error) {
            console.warn("Reminder database sync failed.", error);
        }
    }, 350);
}

async function loadRemindersFromDatabase() {
    if (!window.lifeTrackerApi || !currentUser.userId) {
        return;
    }

    try {
        const result = await window.lifeTrackerApi.getReminders(currentUser.userId);
        const databaseReminders = Array.isArray(result.reminders) ? result.reminders : [];

        if (databaseReminders.length > 0 || reminders.length === 0) {
            reminders = databaseReminders;
            localStorage.setItem(remindersKey, JSON.stringify(reminders));
            renderReminders();
        } else {
            queueReminderSync();
        }
    } catch (error) {
        console.warn("Reminder database load failed. Local data is still available.", error);
    }
}

function addReminder() {
    if (!reminderInput) return;
    const text = reminderInput.value.trim();

    if (!text) {
        alert("Please enter reminder text.");
        return;
    }

    const reminderDateCheck = document.getElementById("reminderDateCheck");
    const reminderDateInput = document.getElementById("reminderDateInput");
    const reminderTimeCheck = document.getElementById("reminderTimeCheck");
    const reminderTimePickerGroup = document.getElementById("reminderTimePickerGroup");

    const dateChecked = reminderDateCheck ? reminderDateCheck.checked : false;
    const timeChecked = reminderTimeCheck ? reminderTimeCheck.checked : false;

    if (!dateChecked && !timeChecked) {
        alert("Please select at least Date or Time.");
        return;
    }

    let finalTimeStr = "";

    if (dateChecked) {
        const dateVal = reminderDateInput ? reminderDateInput.value : "";
        if (!dateVal) {
            alert("Please select a valid date.");
            return;
        }
        finalTimeStr = dateVal; // YYYY-MM-DD
    }

    if (timeChecked) {
        if (!reminderHourSelect || !reminderMinuteSelect || !reminderAmpmSelect) return;
        const hrVal = reminderHourSelect.value;
        const minVal = reminderMinuteSelect.value;
        const ampmVal = reminderAmpmSelect.value;

        // Convert 12h to 24h format: "HH:MM"
        let h = parseInt(hrVal, 10);
        if (ampmVal === "PM" && h < 12) h += 12;
        if (ampmVal === "AM" && h === 12) h = 0;
        const time24h = `${String(h).padStart(2, "0")}:${minVal}`;

        if (finalTimeStr) {
            finalTimeStr += ` ${time24h}`; // YYYY-MM-DD HH:MM
        } else {
            finalTimeStr = time24h; // HH:MM
        }
    }

    reminders.push({
        id: Date.now().toString(),
        text: text,
        time: finalTimeStr
    });

    // Reset inputs
    reminderInput.value = "";
    if (reminderDateInput) {
        reminderDateInput.value = "";
        reminderDateInput.disabled = true;
    }
    if (reminderDateCheck) reminderDateCheck.checked = false;
    if (reminderTimeCheck) reminderTimeCheck.checked = true;
    if (reminderTimePickerGroup) reminderTimePickerGroup.style.display = "flex";
    
    setCurrentTimeInPicker();

    saveReminders();
    renderReminders();
}

function deleteReminder(id) {
    reminders = reminders.filter((r) => r.id !== id);
    saveReminders();
    renderReminders();
}

function playChime() {
    try {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (!AudioContext) return;
        const ctx = new AudioContext();
        
        // Premium arpeggiated chime melody (E Major Chord: E5 -> G#5 -> B5 -> E6)
        const melody = [
            { note: 659.25, time: 0.0 },  // E5
            { note: 830.61, time: 0.12 }, // G#5
            { note: 987.77, time: 0.24 }, // B5
            { note: 1318.51, time: 0.36 } // E6
        ];

        melody.forEach((item) => {
            const osc = ctx.createOscillator();
            const gainNode = ctx.createGain();
            
            osc.type = "sine";
            osc.frequency.setValueAtTime(item.note, ctx.currentTime + item.time);
            
            gainNode.gain.setValueAtTime(0, ctx.currentTime + item.time);
            gainNode.gain.linearRampToValueAtTime(0.2, ctx.currentTime + item.time + 0.04); // Quick fade-in attack
            gainNode.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + item.time + 1.2); // Smooth decay

            osc.connect(gainNode);
            gainNode.connect(ctx.destination);
            
            osc.start(ctx.currentTime + item.time);
            osc.stop(ctx.currentTime + item.time + 1.3);
        });
    } catch (e) {
        console.warn("Failed to play notification chime sound:", e);
    }
}

function playNotification(title, body) {
    // 1. Browser Native Notification (syncs with OS native ringtone/sound settings)
    if (window.Notification && Notification.permission === "granted") {
        try {
            new Notification(title, {
                body: body,
                icon: "assets/image/alogo.jpg"
            });
        } catch (e) {
            console.warn("Failed to trigger native notification:", e);
        }
    }
    // 2. Custom Toast in page & chime fallback
    showToast(title, body);
}

function showToast(title, message) {
    if (!toastContainer) return;

    const toast = document.createElement("div");
    toast.className = "toast";
    toast.innerHTML = `
        <div class="toast-content">
            <span class="toast-icon">🔔</span>
            <div class="toast-details">
                <span class="toast-title">${title}</span>
                <span class="toast-message">${message}</span>
            </div>
        </div>
        <button class="toast-close" aria-label="Close toast">&times;</button>
    `;

    toastContainer.appendChild(toast);
    playChime();

    const closeBtn = toast.querySelector(".toast-close");
    closeBtn.addEventListener("click", () => {
        toast.style.animation = "toastFadeOut 0.3s ease forwards";
        setTimeout(() => toast.remove(), 300);
    });

    setTimeout(() => {
        if (toast.parentNode) {
            toast.style.animation = "toastFadeOut 0.3s ease forwards";
            setTimeout(() => toast.remove(), 300);
        }
    }, 6000);
}

function checkReminders() {
    const now = new Date();
    const currentDateStr = getLocalDateString(now);
    const currentTimeStr = getLocalTimeString(now);
    const currentFullDateTimeStr = `${currentDateStr} ${currentTimeStr}`;

    let toDelete = [];
    
    reminders.forEach((reminder) => {
        let shouldTrigger = false;
        
        if (reminder.time.length === 16 && reminder.time.includes(" ")) {
            // Date and Time: matches "YYYY-MM-DD HH:MM"
            if (reminder.time === currentFullDateTimeStr) {
                shouldTrigger = true;
            }
        } else if (reminder.time.length === 10 && reminder.time.includes("-")) {
            // Date Only: triggers on that date (or past)
            if (currentDateStr >= reminder.time) {
                shouldTrigger = true;
            }
        } else if (reminder.time.length === 5 && reminder.time.includes(":")) {
            // Time Only: triggers daily at that time
            if (reminder.time === currentTimeStr) {
                shouldTrigger = true;
            }
        }
        
        if (shouldTrigger) {
            playNotification("Reminder Alert", reminder.text);
            toDelete.push(reminder.id);
        }
    });

    if (toDelete.length > 0) {
        // Automatically delete reminder after completion
        reminders = reminders.filter((r) => !toDelete.includes(r.id));
        saveReminders();
        renderReminders();
    }
}

// Hook up events
if (addReminderBtn) {
    addReminderBtn.addEventListener("click", addReminder);
}
if (reminderInput) {
    reminderInput.addEventListener("keypress", (event) => {
        if (event.key === "Enter") {
            addReminder();
        }
    });
}

// Setup reminder checkbox triggers
const reminderDateCheck = document.getElementById("reminderDateCheck");
const reminderDateInput = document.getElementById("reminderDateInput");
const reminderTimeCheck = document.getElementById("reminderTimeCheck");
const reminderTimePickerGroup = document.getElementById("reminderTimePickerGroup");

if (reminderDateCheck) {
    reminderDateCheck.addEventListener("change", () => {
        if (reminderDateCheck.checked) {
            reminderDateInput.disabled = false;
            reminderDateInput.value = getLocalDateString();
        } else {
            reminderDateInput.disabled = true;
            reminderDateInput.value = "";
        }
    });
}

if (reminderTimeCheck) {
    reminderTimeCheck.addEventListener("change", () => {
        if (reminderTimeCheck.checked) {
            reminderTimePickerGroup.style.display = "flex";
        } else {
            reminderTimePickerGroup.style.display = "none";
        }
    });
}

// Request Notification permission
if (window.Notification && Notification.permission !== "granted" && Notification.permission !== "denied") {
    Notification.requestPermission();
}

// Start checking reminders periodically
setInterval(checkReminders, 15000);

async function loadUserProfileFromDatabase() {
    if (!window.lifeTrackerApi || !currentUser.userId) {
        return;
    }

    try {
        const result = await window.lifeTrackerApi.getUser(currentUser.userId);
        if (result.user) {
            currentUser = { ...currentUser, ...result.user };
            localStorage.setItem("currentUser", JSON.stringify(currentUser));
            localStorage.setItem("lifeTrackerUser", JSON.stringify(currentUser));
            
            // Sync profile photo locally
            if (currentUser.profilePhoto) {
                localStorage.setItem(profilePhotoKey, currentUser.profilePhoto);
                const profileImgElement = document.getElementById("profileImage");
                if (profileImgElement) {
                    profileImgElement.src = currentUser.profilePhoto;
                }
            }
            
            // Re-apply profile, theme, and stats
            if (typeof setupUserProfile === "function") setupUserProfile();
            if (typeof applyTheme === "function") applyTheme();
            if (typeof updateStats === "function") updateStats();
        }
    } catch (error) {
        console.warn("Failed to load user profile from database.", error);
        if (error.status === 404) {
            console.log("Stale user session detected. Logging out...");
            localStorage.removeItem("currentUser");
            window.location.href = "login.html";
        }
    }
}

renderReminders();
loadRemindersFromDatabase();
loadUserProfileFromDatabase();

function setupCopyButton(btnId, textId) {
    const btn = document.getElementById(btnId);
    if (!btn) return;
    btn.addEventListener("click", () => {
        const textElement = document.getElementById(textId);
        if (!textElement) return;
        const text = textElement.textContent;

        function fallbackCopy() {
            const textArea = document.createElement("textarea");
            textArea.value = text;
            textArea.style.position = "fixed";
            document.body.appendChild(textArea);
            textArea.focus();
            textArea.select();
            try {
                document.execCommand("copy");
                const oldText = btn.textContent;
                btn.textContent = "✔ Copied";
                setTimeout(() => { btn.textContent = oldText; }, 1500);
            } catch (err) {
                console.error("Fallback copy failed:", err);
            }
            document.body.removeChild(textArea);
        }

        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(() => {
                const oldText = btn.textContent;
                btn.textContent = "✔ Copied";
                setTimeout(() => { btn.textContent = oldText; }, 1500);
            }).catch(err => {
                console.warn("Clipboard API failed, trying fallback:", err);
                fallbackCopy();
            });
        } else {
            fallbackCopy();
        }
    });
}

setupCopyButton("copyPasswordChangeOtpBtn", "passwordChangeOtpText");

// === TASKS FEATURE (IBM Cloudant + TATHASTHU Live Sync) ===
const tasksKey = `lifeTrackerTasks_${currentUser.userId}`;
let tasks = JSON.parse(localStorage.getItem(tasksKey)) || [];
const taskInput = document.getElementById("taskInput");
const taskPrioritySelect = document.getElementById("taskPrioritySelect");
const taskDueDateInput = document.getElementById("taskDueDateInput");
const addTaskBtn = document.getElementById("addTaskBtn");
const taskBody = document.getElementById("taskBody");
const tasksSummaryBadge = document.getElementById("tasksSummaryBadge");

function saveTasksLocally() {
    localStorage.setItem(tasksKey, JSON.stringify(tasks));
}

function renderTasks() {
    if (!taskBody) return;
    taskBody.innerHTML = "";

    const pendingCount = tasks.filter((t) => t.status !== "completed").length;
    if (tasksSummaryBadge) {
        tasksSummaryBadge.textContent = `${pendingCount} Pending • ${tasks.length} Total`;
    }

    if (tasks.length === 0) {
        const row = document.createElement("tr");
        row.innerHTML = `<td colspan="5" class="empty-state">No tasks added yet. Add one above or ask TATHASTHU!</td>`;
        taskBody.appendChild(row);
        return;
    }

    tasks.forEach((task) => {
        const isDone = task.status === "completed";
        const row = document.createElement("tr");
        if (isDone) row.classList.add("task-done-row");

        const checkCell = document.createElement("td");
        const checkBtn = document.createElement("button");
        checkBtn.type = "button";
        checkBtn.className = `tick-btn${isDone ? " completed" : ""}`;
        checkBtn.innerHTML = isDone ? "&check;" : "";
        checkBtn.title = isDone ? "Mark pending" : "Mark completed";
        checkBtn.setAttribute("aria-label", `Toggle ${task.title}`);
        checkBtn.addEventListener("click", () => toggleTaskStatus(task));
        checkCell.appendChild(checkBtn);
        row.appendChild(checkCell);

        const titleCell = document.createElement("td");
        titleCell.className = "task-title-cell";
        titleCell.textContent = task.title;
        row.appendChild(titleCell);

        const priorityCell = document.createElement("td");
        const badge = document.createElement("span");
        const prio = (task.priority || "medium").toLowerCase();
        badge.className = `task-priority-badge priority-${prio}`;
        badge.textContent = prio.charAt(0).toUpperCase() + prio.slice(1);
        priorityCell.appendChild(badge);
        row.appendChild(priorityCell);

        const dueCell = document.createElement("td");
        dueCell.textContent = task.dueDate || "—";
        row.appendChild(dueCell);

        const actionCell = document.createElement("td");
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "delete-reminder-btn";
        delBtn.innerHTML = "&times;";
        delBtn.title = "Delete task";
        delBtn.addEventListener("click", () => {
            if (confirm(`Delete task "${task.title}"?`)) {
                deleteTaskItem(task.id);
            }
        });
        actionCell.appendChild(delBtn);
        row.appendChild(actionCell);

        taskBody.appendChild(row);
    });
}

async function loadTasksFromDatabase() {
    if (!window.lifeTrackerApi || !currentUser.userId || !window.lifeTrackerApi.getAuthToken()) {
        renderTasks();
        return;
    }

    try {
        const result = await window.lifeTrackerApi.getTasks(currentUser.userId);
        if (Array.isArray(result.tasks)) {
            tasks = result.tasks;
            saveTasksLocally();
            renderTasks();
        }
    } catch (error) {
        console.warn("Tasks database load notice:", error.message);
        renderTasks();
    }
}

async function addTaskItem() {
    if (!taskInput) return;
    const title = taskInput.value.trim();
    if (!title) {
        alert("Please enter a task title.");
        return;
    }

    const priority = taskPrioritySelect ? taskPrioritySelect.value : "medium";
    const dueDate = taskDueDateInput ? taskDueDateInput.value : "";

    try {
        if (window.lifeTrackerApi && window.lifeTrackerApi.getAuthToken()) {
            const result = await window.lifeTrackerApi.createTask(currentUser.userId, { title, priority, dueDate });
            if (result.task) {
                tasks.unshift(result.task);
                saveTasksLocally();
                renderTasks();
                taskInput.value = "";
                if (taskDueDateInput) taskDueDateInput.value = "";
                return;
            }
        }
    } catch (error) {
        console.warn("Database task create failed, saving locally:", error.message);
    }

    tasks.unshift({
        id: `task_${Date.now()}`,
        title,
        priority,
        dueDate,
        status: "pending"
    });
    saveTasksLocally();
    renderTasks();
    taskInput.value = "";
    if (taskDueDateInput) taskDueDateInput.value = "";
}

async function toggleTaskStatus(task) {
    const nextStatus = task.status === "completed" ? "pending" : "completed";
    task.status = nextStatus;
    saveTasksLocally();
    renderTasks();

    try {
        if (window.lifeTrackerApi && window.lifeTrackerApi.getAuthToken()) {
            await window.lifeTrackerApi.updateTask(currentUser.userId, task.id, { status: nextStatus });
        }
    } catch (error) {
        console.warn("Database task update failed:", error.message);
    }
}

async function deleteTaskItem(taskId) {
    tasks = tasks.filter((t) => t.id !== taskId);
    saveTasksLocally();
    renderTasks();

    try {
        if (window.lifeTrackerApi && window.lifeTrackerApi.getAuthToken()) {
            await window.lifeTrackerApi.deleteTask(currentUser.userId, taskId);
        }
    } catch (error) {
        console.warn("Database task delete failed:", error.message);
    }
}

if (addTaskBtn) {
    addTaskBtn.addEventListener("click", addTaskItem);
}
if (taskInput) {
    taskInput.addEventListener("keypress", (event) => {
        if (event.key === "Enter") addTaskItem();
    });
}

renderTasks();
loadTasksFromDatabase();

// Expose live sync hooks for TATHASTHU AI Assistant
window.lifeTrackerSync = {
    refreshTasks: loadTasksFromDatabase,
    refreshHabits: loadHabitsFromDatabase,
    refreshReminders: loadRemindersFromDatabase,
    refreshProfile: loadUserProfileFromDatabase,
    applyThemeByName(themeName) {
        if (!themeVideos[themeName]) return;
        currentUser.theme = themeName;
        applyTheme();
    }
};





