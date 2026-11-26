// ==============================================================================
// VARNAM RESTAURANT & BAR - FRONTEND APPLICATION
// ==============================================================================

// 1. SUPABASE CLIENT INITIALIZATION
const CONFIG = window.VARNAM_CONFIG || {};
const SUPABASE_URL = (CONFIG.SUPABASE_URL && CONFIG.SUPABASE_URL !== "YOUR_PROJECT_URL")
    ? CONFIG.SUPABASE_URL
    : "https://pgkbodkcriymqcgokhqi.supabase.co";
const SUPABASE_ANON_KEY = (CONFIG.SUPABASE_ANON_KEY && CONFIG.SUPABASE_ANON_KEY !== "YOUR_ANON_KEY")
    ? CONFIG.SUPABASE_ANON_KEY
    : "sb_publishable_pVuI63DDpziCBg_ja9NjHA__l1DGXCq";

const isConfigured = SUPABASE_URL !== "YOUR_PROJECT_URL" && SUPABASE_ANON_KEY !== "YOUR_ANON_KEY";

const db = (window.supabase && isConfigured)
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true
        }
    })
    : null;

// View references
const pages = {
    login: document.getElementById("loginView"),
    signup: document.getElementById("signupView"),
    forgot: document.getElementById("forgotView"),
    recovery: document.getElementById("recoveryView"),
    account: document.getElementById("accountView"),
    menu: document.getElementById("menuView"),
    cart: document.getElementById("cartView"),
    orders: document.getElementById("ordersView"),
    reservation: document.getElementById("reservationView"),
    profile: document.getElementById("profileView")
};

// Forms
const loginForm = document.getElementById("loginForm");
const signupForm = document.getElementById("signupForm");
const forgotForm = document.getElementById("forgotForm");
const recoveryForm = document.getElementById("recoveryForm");
const profileForm = document.getElementById("profileForm");
const reservationForm = document.getElementById("reservationForm");

// State
let currentUser = null;        // Supabase auth user
let currentProfile = null;     // public.profiles record
let signupPhotoBlob = null;    // Temporary Blob for signup avatar upload
let isSigningUp = false;       // Prevents auto-login during account creation
let isRecoveryMode = false;    // Prevents dashboard jump during password reset
let cart = [];                 // Cart items
let menuItems = [];            // Loaded from Supabase menu_items table
let selectedCategory = "All";
let vegOnlyFilter = false;
let searchQuery = "";
let customerOrdersChannel = null;

// VN-037: Indian Currency Formatter (₹)
const inrFormatter = new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0
});

function formatPrice(amount) {
    return inrFormatter.format(amount || 0);
}

// ------------------------------------------------------------------------------
// DATE & TIME HELPERS (VN-021: IST Timezone calculations)
// ------------------------------------------------------------------------------

function getISTDate() {
    const now = new Date();
    // Convert current UTC time to IST (UTC + 5:30)
    const istOffset = 5.5 * 60 * 60 * 1000;
    const istTime = new Date(now.getTime() + (now.getTimezoneOffset() * 60 * 1000) + istOffset);
    return istTime;
}

function todayString() {
    const ist = getISTDate();
    const year = ist.getFullYear();
    const month = String(ist.getMonth() + 1).padStart(2, "0");
    const day = String(ist.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

function calculateAge(dobString) {
    if (!dobString) return null;
    const dob = new Date(dobString);
    if (isNaN(dob.getTime())) return null;
    const today = getISTDate();
    let age = today.getFullYear() - dob.getFullYear();
    const m = today.getMonth() - dob.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) {
        age--;
    }
    return age;
}

// ------------------------------------------------------------------------------
// UI & NAVIGATION HELPERS (VN-028, VN-047)
// ------------------------------------------------------------------------------

function setMessage(id, text, ok = false) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.classList.toggle("ok", ok);
}

function showPage(page, pushHistory = true) {
    let targetPage = page;
    if (!pages[targetPage]) targetPage = "login";

    Object.entries(pages).forEach(([name, element]) => {
        if (element) {
            element.hidden = name !== targetPage;
        }
    });

    // VN-047: Move keyboard/screen-reader focus to the view heading
    const activeSection = pages[targetPage];
    if (activeSection) {
        const h2 = activeSection.querySelector("h2");
        if (h2) {
            h2.setAttribute("tabindex", "-1");
            h2.focus();
        }
    }

    // VN-028: Browser History & Hash Navigation
    if (pushHistory && window.location.hash !== "#" + targetPage) {
        window.history.pushState({ page: targetPage }, "", "#" + targetPage);
    }

    // Clear stale messages on page transition
    ["loginMessage", "signupMessage", "forgotMessage", "recoveryMessage", "cartMessage", "orderMessage", "reservationMessage", "profileMessage"]
        .forEach(id => setMessage(id, ""));
}

window.addEventListener("popstate", event => {
    const pageFromState = event.state?.page || window.location.hash.slice(1);
    if (pageFromState && pages[pageFromState]) {
        if (pageFromState !== "login" && pageFromState !== "signup" && pageFromState !== "forgot" && pageFromState !== "recovery" && pageFromState !== "menu") {
            if (!currentUser) {
                showPage("login", false);
                return;
            }
        }
        showPage(pageFromState, false);
    } else {
        showPage(currentUser ? "account" : "login", false);
    }
});

function requireLogin() {
    if (!currentUser) {
        showPage("login");
        setMessage("loginMessage", "Please log in to continue.");
        return false;
    }
    return true;
}

// VN-018: Human-Friendly Error Messages
function getFriendlyErrorMessage(error, defaultMsg = "An error occurred. Please try again.") {
    if (!error) return defaultMsg;
    const msg = (error.message || "").toLowerCase();

    if (msg.includes("invalid login credentials")) {
        return "Incorrect email or password. Please try again.";
    }
    if (msg.includes("email rate limit exceeded") || msg.includes("over_email_send_rate_limit")) {
        return "Email limit reached. Please wait a few minutes before trying again.";
    }
    if (msg.includes("user already registered") || msg.includes("already exists")) {
        return "An account with this email already exists. Please log in.";
    }
    if (msg.includes("password should be at least")) {
        return "Password must have at least 8 characters.";
    }
    if (msg.includes("alcohol can only be ordered")) {
        return "Alcohol can only be ordered by guests aged 21 or over. Please verify your date of birth.";
    }
    if (msg.includes("table number")) {
        return "Please specify your Table Number for Dine-in orders.";
    }
    if (msg.includes("jwt") || msg.includes("session")) {
        return "Your session has expired. Please log in again.";
    }
    if (msg.includes("network") || msg.includes("failed to fetch")) {
        return "Network connection issue. Please check your internet connection.";
    }
    return error.message || defaultMsg;
}

// ------------------------------------------------------------------------------
// CART STORAGE & RECONCILIATION (VN-019, VN-036)
// ------------------------------------------------------------------------------

function getCartStorageKey() {
    return currentUser ? "varnamCart_" + currentUser.id : "varnamCart_guest";
}

function loadUserCart() {
    try {
        cart = JSON.parse(localStorage.getItem(getCartStorageKey())) || [];
    } catch {
        cart = [];
    }
    reconcileCart();
}

function saveCart() {
    try {
        localStorage.setItem(getCartStorageKey(), JSON.stringify(cart));
    } catch (e) {
        console.warn("Could not save cart locally:", e);
    }
}

// VN-019: Reconcile cart against real-time menu data (prices & availability)
function reconcileCart() {
    if (!menuItems || menuItems.length === 0 || cart.length === 0) return;

    let cartUpdated = false;
    const updatedCart = [];

    cart.forEach(cartItem => {
        const menuItem = menuItems.find(m => m.id === cartItem.id);
        if (!menuItem || !menuItem.available) {
            // Drop unavailable items
            cartUpdated = true;
        } else {
            if (cartItem.price !== Number(menuItem.price) || cartItem.name !== menuItem.name) {
                cartItem.price = Number(menuItem.price);
                cartItem.name = menuItem.name;
                cartUpdated = true;
            }
            if (cartItem.quantity > 20) {
                cartItem.quantity = 20;
                cartUpdated = true;
            }
            updatedCart.push(cartItem);
        }
    });

    cart = updatedCart;
    saveCart();
    updateCart();

    if (cartUpdated) {
        setMessage("cartMessage", "Your cart was updated to reflect current menu availability and prices.");
    }
}

// ------------------------------------------------------------------------------
// AUTHENTICATION & PROFILE (VN-006, VN-008, VN-009, VN-034)
// ------------------------------------------------------------------------------

async function fetchUserProfile(userId) {
    if (!db) return null;
    try {
        const { data, error } = await db
            .from("profiles")
            .select("*")
            .eq("id", userId)
            .maybeSingle();

        if (error) {
            console.error("Error fetching profile:", error);
            return null;
        }
        return data;
    } catch (e) {
        console.error("Profile query error:", e);
        return null;
    }
}

async function handleUserLoggedIn(user, switchPage = true) {
    currentUser = user;
    currentProfile = await fetchUserProfile(user.id);

    if (!currentProfile) {
        currentProfile = {
            id: user.id,
            name: user.user_metadata?.name || "Guest",
            date_of_birth: user.user_metadata?.date_of_birth || null,
            photo_url: null,
            is_admin: false
        };
    }

    // Auto-heal DOB: If profiles table has null/empty date_of_birth,
    // sync it from the user's registration metadata to ensure it never resets
    const metaDob = user.user_metadata?.date_of_birth;
    if (metaDob && (!currentProfile.date_of_birth || currentProfile.date_of_birth === "")) {
        try {
            await db
                .from("profiles")
                .update({ date_of_birth: metaDob })
                .eq("id", user.id);
            currentProfile.date_of_birth = metaDob;
        } catch (err) {
            console.warn("Could not sync DOB to profiles:", err);
            currentProfile.date_of_birth = metaDob;
        }
    }

    // Check if there is a pending avatar from pre-confirmation signup
    const pendingAvatar = localStorage.getItem("varnam_pending_avatar_" + user.email);
    if (pendingAvatar && !currentProfile.photo_url) {
        uploadPendingAvatar(user.id, pendingAvatar);
    }

    loadUserCart();
    updateDashboard();
    updateCart();

    // VN-020: Subscribe to live customer order status updates
    subscribeCustomerOrders(user.id);

    if (switchPage) {
        showPage("account");
    }
}

async function uploadPendingAvatar(userId, base64Data) {
    try {
        const res = await fetch(base64Data);
        const blob = await res.blob();
        const photoUrl = await uploadAvatarToStorage(userId, blob);
        if (photoUrl) {
            await db.from("profiles").update({ photo_url: photoUrl }).eq("id", userId);
            currentProfile.photo_url = photoUrl;
            updateDashboard();
            localStorage.removeItem("varnam_pending_avatar_" + currentUser.email);
        }
    } catch (e) {
        console.warn("Could not upload pending avatar:", e);
    }
}

// VN-034: Validate photo_url to prevent arbitrary CSS injection
function safePhotoUrl(url) {
    if (!url) return null;
    try {
        const parsed = new URL(url);
        if (parsed.protocol === "https:" || parsed.protocol === "http:") {
            return encodeURI(url);
        }
    } catch {
        return null;
    }
    return null;
}

function updateDashboard() {
    if (!currentUser || !currentProfile) return;

    const name = currentProfile.name || currentUser.user_metadata?.name || "Guest";
    document.getElementById("welcomeMessage").textContent = "Welcome, " + name;
    document.getElementById("customerEmail").textContent = currentUser.email || "";

    const avatar = document.getElementById("avatar");
    const cleanUrl = safePhotoUrl(currentProfile.photo_url);
    if (cleanUrl) {
        avatar.style.backgroundImage = `url("${cleanUrl}")`;
        avatar.textContent = "";
    } else {
        avatar.style.backgroundImage = "none";
        avatar.textContent = name.charAt(0).toUpperCase();
    }

    const adminBtn = document.getElementById("adminButton");
    if (adminBtn) {
        adminBtn.hidden = !currentProfile.is_admin;
        adminBtn.onclick = () => {
            window.location.href = "admin.html";
        };
    }
}

// ------------------------------------------------------------------------------
// PHOTO PROCESSING (VN-046: Canvas background fill & file reset)
// ------------------------------------------------------------------------------

function processImageFile(file, callback) {
    if (!file) return;

    if (!file.type.startsWith("image/")) {
        alert("Please select a valid image file (JPG or PNG).");
        return;
    }

    if (file.size > 5 * 1024 * 1024) {
        alert("Image must be smaller than 5 MB.");
        return;
    }

    const reader = new FileReader();
    reader.onload = e => {
        const image = new Image();
        image.onload = () => {
            const size = 200;
            const side = Math.min(image.width, image.height);
            const canvas = document.createElement("canvas");
            canvas.width = size;
            canvas.height = size;
            const ctx = canvas.getContext("2d");

            // VN-046: Fill canvas with card cream background so transparent PNGs render cleanly
            ctx.fillStyle = "#F6ECD9";
            ctx.fillRect(0, 0, size, size);

            ctx.drawImage(
                image,
                (image.width - side) / 2, (image.height - side) / 2, side, side,
                0, 0, size, size
            );

            canvas.toBlob(blob => {
                callback(blob, canvas.toDataURL("image/jpeg", 0.85));
            }, "image/jpeg", 0.85);
        };
        image.onerror = () => alert("That image could not be read. Try a different JPG or PNG.");
        image.src = e.target.result;
    };
    reader.readAsDataURL(file);
}

async function uploadAvatarToStorage(userId, blob) {
    if (!db) return null;
    try {
        const filePath = `${userId}/avatar.jpg`;
        const { error: uploadError } = await db.storage
            .from("avatars")
            .upload(filePath, blob, {
                contentType: "image/jpeg",
                upsert: true
            });

        if (uploadError) {
            console.error("Storage upload error:", uploadError);
            return null;
        }

        const { data } = db.storage.from("avatars").getPublicUrl(filePath);
        return data?.publicUrl ? `${data.publicUrl}?t=${Date.now()}` : null;
    } catch (e) {
        console.error("Avatar upload exception:", e);
        return null;
    }
}

// ------------------------------------------------------------------------------
// EVENT LISTENERS & AUTH FLOWS (VN-007, VN-011, VN-013, VN-014, VN-016)
// ------------------------------------------------------------------------------

// Password visibility toggles
function setupPasswordToggle(inputId, buttonId) {
    const input = document.getElementById(inputId);
    const button = document.getElementById(buttonId);
    if (!input || !button) return;
    button.onclick = () => {
        const isPassword = input.type === "password";
        input.type = isPassword ? "text" : "password";
        button.textContent = isPassword ? "Hide" : "Show";
        button.setAttribute("aria-pressed", isPassword ? "true" : "false");
    };
}

setupPasswordToggle("password", "showPassword");
setupPasswordToggle("signupPassword", "showSignupPassword");
setupPasswordToggle("confirmPassword", "showConfirmPassword");
setupPasswordToggle("newPassword", "showNewPassword");
setupPasswordToggle("confirmNewPassword", "showConfirmNewPassword");

// Live password matching feedback
const confirmPassInput = document.getElementById("confirmPassword");
if (confirmPassInput) {
    confirmPassInput.addEventListener("input", () => {
        const p1 = document.getElementById("signupPassword").value;
        const p2 = confirmPassInput.value;
        if (p2.length > 0 && p1 !== p2) {
            setMessage("signupMessage", "Passwords do not match yet.");
        } else {
            setMessage("signupMessage", "");
        }
    });
}

// Navigation between Auth cards
document.getElementById("openSignup").onclick = () => showPage("signup");
document.getElementById("openLogin").onclick = () => showPage("login");
document.getElementById("signupBack").onclick = () => showPage("login");
document.getElementById("forgotButton").onclick = () => showPage("forgot");
document.getElementById("forgotBack").onclick = () => showPage("login");

// VN-040: Browse menu as guest without logging in
document.getElementById("browseMenuBtn").onclick = () => {
    showPage("menu");
};

// Signup photo selector (VN-046: Clears file input value so re-selecting triggers change)
document.getElementById("uploadButton").onclick = () => {
    document.getElementById("photoInput").click();
};

document.getElementById("photoInput").addEventListener("change", event => {
    const file = event.target.files[0];
    processImageFile(file, (blob, dataUrl) => {
        signupPhotoBlob = blob;
        const preview = document.getElementById("photoPreview");
        preview.style.backgroundImage = `url("${dataUrl}")`;
        preview.textContent = "";
        preview.classList.add("has");
        event.target.value = "";
    });
});

// SIGNUP FORM SUBMISSION (VN-011, VN-013, VN-014, VN-017)
signupForm.addEventListener("submit", async event => {
    event.preventDefault();
    const btn = document.getElementById("signupSubmitBtn");
    const name = document.getElementById("fullName").value.trim();
    const dob = document.getElementById("signupDob").value;
    const email = document.getElementById("signupEmail").value.trim().toLowerCase();
    const password = document.getElementById("signupPassword").value;
    const confirm = document.getElementById("confirmPassword").value;
    const termsChecked = document.getElementById("termsConsent").checked;

    setMessage("signupMessage", "");

    // VN-045: Name validation (letters and standard name chars, 2-60 chars)
    if (!name || name.length < 2 || name.length > 60 || !/\p{L}/u.test(name)) {
        setMessage("signupMessage", "Please enter a valid full name (2–60 characters).");
        return;
    }

    // VN-013: 18+ minimum age requirement
    const age = calculateAge(dob);
    if (age === null || age < 18) {
        setMessage("signupMessage", "You must be at least 18 years old to register an account.");
        return;
    }

    // VN-013: Terms consent check
    if (!termsChecked) {
        setMessage("signupMessage", "Please agree to the Terms of Service & Privacy Policy.");
        return;
    }

    // VN-014: Minimum 8 characters password policy
    if (password.length < 8) {
        setMessage("signupMessage", "Password must have at least 8 characters.");
        return;
    }

    if (password !== confirm) {
        setMessage("signupMessage", "Passwords do not match.");
        return;
    }

    if (!db) {
        setMessage("signupMessage", "Database client not connected.");
        return;
    }

    // VN-011: Prevent double submission
    btn.disabled = true;
    btn.textContent = "Creating account...";

    try {
        isSigningUp = true;
        const { data, error } = await db.auth.signUp({
            email,
            password,
            options: {
                data: {
                    name,
                    date_of_birth: dob
                }
            }
        });

        if (error) {
            isSigningUp = false;
            setMessage("signupMessage", getFriendlyErrorMessage(error));
            btn.disabled = false;
            btn.textContent = "Create account";
            return;
        }

        // If user already existed, Supabase returns empty identities array
        if (data.user && data.user.identities && data.user.identities.length === 0) {
            isSigningUp = false;
            setMessage("signupMessage", "An account with this email already exists. Please log in.");
            btn.disabled = false;
            btn.textContent = "Create account";
            return;
        }

        // If email confirmation is enabled, session will be null
        if (!data.session) {
            if (signupPhotoBlob) {
                // Save pending avatar data URL to localStorage for upload after verification
                const reader = new FileReader();
                reader.onload = () => {
                    localStorage.setItem("varnam_pending_avatar_" + email, reader.result);
                };
                reader.readAsDataURL(signupPhotoBlob);
            }
            signupForm.reset();
            signupPhotoBlob = null;
            isSigningUp = false;
            showPage("login");
            setMessage("loginMessage", "Account registered! Please check your email to verify your account, then log in.", true);
            btn.disabled = false;
            btn.textContent = "Create account";
            return;
        }

        // Session was returned immediately (Confirm email is OFF)
        if (data.session && data.user) {
            // Explicitly ensure date_of_birth and name are written to public.profiles
            await db.from("profiles").update({
                name: name,
                date_of_birth: dob
            }).eq("id", data.user.id);

            if (signupPhotoBlob) {
                const photoUrl = await uploadAvatarToStorage(data.user.id, signupPhotoBlob);
                if (photoUrl) {
                    await db.from("profiles").update({ photo_url: photoUrl }).eq("id", data.user.id);
                }
            }
        }

        // Sign out to redirect to the login screen
        await db.auth.signOut();
        currentUser = null;
        currentProfile = null;
        isSigningUp = false;

        signupForm.reset();
        signupPhotoBlob = null;
        const preview = document.getElementById("photoPreview");
        if (preview) {
            preview.style.backgroundImage = "none";
            preview.textContent = "Photo";
            preview.classList.remove("has");
        }

        document.getElementById("email").value = email;
        document.getElementById("password").value = "";

        showPage("login");
        setMessage("loginMessage", "Account created successfully! Please log in.", true);

    } catch (e) {
        isSigningUp = false;
        setMessage("signupMessage", getFriendlyErrorMessage(e));
    } finally {
        btn.disabled = false;
        btn.textContent = "Create account";
    }
});

// LOGIN FORM SUBMISSION (VN-007, VN-011, VN-016)
loginForm.addEventListener("submit", async event => {
    event.preventDefault();
    const submitBtn = loginForm.querySelector("button[type='submit']");
    const email = document.getElementById("email").value.trim().toLowerCase();
    // VN-016: Do NOT trim password at login so special spaces entered by user match
    const password = document.getElementById("password").value;
    const remember = document.getElementById("remember").checked;

    setMessage("loginMessage", "");

    if (!db) {
        setMessage("loginMessage", "Database client not connected.");
        return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = "Logging in...";

    try {
        const { data, error } = await db.auth.signInWithPassword({
            email,
            password
        });

        if (error) {
            setMessage("loginMessage", getFriendlyErrorMessage(error));
            return;
        }

        if (data.user) {
            // VN-007: Safe Session Persistence (Never use destructive pagehide!)
            if (remember) {
                localStorage.setItem("varnam_remember_login", "true");
            } else {
                localStorage.removeItem("varnam_remember_login");
                sessionStorage.setItem("varnam_session_active", "true");
            }

            loginForm.reset();
            await handleUserLoggedIn(data.user);
        }
    } catch (e) {
        setMessage("loginMessage", getFriendlyErrorMessage(e));
    } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = "Log in";
    }
});

// FORGOT PASSWORD SUBMISSION (VN-011)
forgotForm.addEventListener("submit", async event => {
    event.preventDefault();
    const btn = forgotForm.querySelector("button[type='submit']");
    const email = document.getElementById("forgotEmail").value.trim().toLowerCase();
    setMessage("forgotMessage", "");

    if (!db) {
        setMessage("forgotMessage", "Database client not connected.");
        return;
    }

    btn.disabled = true;
    btn.textContent = "Sending link...";

    try {
        const { error } = await db.auth.resetPasswordForEmail(email, {
            redirectTo: window.location.origin + window.location.pathname
        });

        if (error) {
            setMessage("forgotMessage", getFriendlyErrorMessage(error));
            return;
        }

        setMessage("forgotMessage", "Password reset link sent! Please check your email inbox.", true);
    } catch (e) {
        setMessage("forgotMessage", getFriendlyErrorMessage(e));
    } finally {
        btn.disabled = false;
        btn.textContent = "Send reset link";
    }
});

// PASSWORD RECOVERY SUBMISSION (VN-009, VN-011, VN-014)
recoveryForm.addEventListener("submit", async event => {
    event.preventDefault();
    const btn = document.getElementById("recoverySubmitBtn");
    const newPassword = document.getElementById("newPassword").value;
    const confirmNewPassword = document.getElementById("confirmNewPassword").value;
    setMessage("recoveryMessage", "");

    if (newPassword.length < 8) {
        setMessage("recoveryMessage", "Password must have at least 8 characters.");
        return;
    }

    if (newPassword !== confirmNewPassword) {
        setMessage("recoveryMessage", "Passwords do not match.");
        return;
    }

    btn.disabled = true;
    btn.textContent = "Updating...";

    try {
        const { error } = await db.auth.updateUser({ password: newPassword });
        if (error) {
            setMessage("recoveryMessage", getFriendlyErrorMessage(error));
            return;
        }

        // VN-009: Sign out recovery session and prompt manual login
        await db.auth.signOut();
        isRecoveryMode = false;
        recoveryForm.reset();
        showPage("login");
        setMessage("loginMessage", "Password updated successfully. Please log in with your new password.", true);
    } catch (e) {
        setMessage("recoveryMessage", getFriendlyErrorMessage(e));
    } finally {
        btn.disabled = false;
        btn.textContent = "Save new password";
    }
});

// LOGOUT
document.getElementById("logoutButton").onclick = async () => {
    if (customerOrdersChannel) {
        customerOrdersChannel.unsubscribe();
        customerOrdersChannel = null;
    }
    if (db) {
        await db.auth.signOut();
    }
    currentUser = null;
    currentProfile = null;
    cart = [];
    loginForm.reset();
    showPage("login");
};

// ------------------------------------------------------------------------------
// NAVIGATION BUTTONS
// ------------------------------------------------------------------------------

document.getElementById("menuButton").onclick = () => {
    loadMenu();
    showPage("menu");
};

document.getElementById("ordersButton").onclick = () => {
    if (requireLogin()) {
        displayOrders();
        showPage("orders");
    }
};

document.getElementById("reservationButton").onclick = () => {
    if (requireLogin()) {
        displayReservations();
        showPage("reservation");
    }
};

document.getElementById("profileButton").onclick = () => {
    if (!requireLogin()) return;
    displayProfile();
    showPage("profile");
};

document.getElementById("backDashboard").onclick = () => {
    showPage(currentUser ? "account" : "login");
};
document.getElementById("backMenu").onclick = () => showPage("menu");
document.getElementById("backOrders").onclick = () => showPage("account");
document.getElementById("backReservation").onclick = () => showPage("account");
document.getElementById("backProfile").onclick = () => showPage("account");

// ------------------------------------------------------------------------------
// PROFILE DISPLAY & EDITING (VN-006, VN-034, VN-045, VN-046)
// ------------------------------------------------------------------------------

function displayProfile() {
    if (!currentUser || !currentProfile) return;

    const details = document.getElementById("profileDetails");
    const avatar = document.getElementById("profileAvatar");
    details.replaceChildren();

    const nameP = document.createElement("p");
    nameP.textContent = "Name: " + (currentProfile.name || "Guest");

    const emailP = document.createElement("p");
    emailP.textContent = "Email: " + (currentUser.email || "");

    const dobP = document.createElement("p");
    const age = calculateAge(currentProfile.date_of_birth);
    const ageLabel = age !== null ? ` (${age} years old)` : "";
    dobP.textContent = "Date of Birth: " + (currentProfile.date_of_birth ? `${currentProfile.date_of_birth}${ageLabel}` : "Not specified");

    const roleP = document.createElement("p");
    roleP.textContent = "Account Role: " + (currentProfile.is_admin ? "Administrator" : "Customer");

    details.append(nameP, emailP, dobP, roleP);

    const cleanUrl = safePhotoUrl(currentProfile.photo_url);
    if (cleanUrl) {
        avatar.style.backgroundImage = `url("${cleanUrl}")`;
        avatar.textContent = "";
    } else {
        avatar.style.backgroundImage = "none";
        avatar.textContent = (currentProfile.name || "V").charAt(0).toUpperCase();
    }

    document.getElementById("profileName").value = currentProfile.name || "";
    const profileDobInput = document.getElementById("profileDob");
    profileDobInput.value = currentProfile.date_of_birth || "";
    // If DOB is already recorded, lock it so users cannot tamper with age for alcohol orders
    if (currentProfile.date_of_birth) {
        profileDobInput.readOnly = true;
        profileDobInput.style.backgroundColor = "#EFEBE4";
    } else {
        profileDobInput.readOnly = false;
        profileDobInput.style.backgroundColor = "";
    }
}

// Change Profile Photo in Profile View
document.getElementById("changePhotoBtn").onclick = () => {
    document.getElementById("profilePhotoInput").click();
};

document.getElementById("profilePhotoInput").addEventListener("change", async event => {
    const file = event.target.files[0];
    if (!file || !currentUser) return;

    processImageFile(file, async (blob) => {
        setMessage("profileMessage", "Uploading photo...");
        const photoUrl = await uploadAvatarToStorage(currentUser.id, blob);
        if (photoUrl) {
            const { error } = await db
                .from("profiles")
                .update({ photo_url: photoUrl })
                .eq("id", currentUser.id);

            if (!error) {
                currentProfile.photo_url = photoUrl;
                displayProfile();
                updateDashboard();
                setMessage("profileMessage", "Photo updated successfully!", true);
            } else {
                setMessage("profileMessage", getFriendlyErrorMessage(error));
            }
        } else {
            setMessage("profileMessage", "Could not save photo. You can try again later.");
        }
        event.target.value = "";
    });
});

// Update Profile Form (VN-045: Name length validation)
profileForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!currentUser) return;

    const name = document.getElementById("profileName").value.trim();
    const dob = document.getElementById("profileDob").value;
    setMessage("profileMessage", "");

    if (!name || name.length < 2 || name.length > 60 || !/\p{L}/u.test(name)) {
        setMessage("profileMessage", "Please enter a valid full name (2–60 characters).");
        return;
    }

    if (!db) {
        setMessage("profileMessage", "Database not configured yet.");
        return;
    }

    try {
        const updateData = { name };
        // Only set DOB if not previously locked
        if (!currentProfile.date_of_birth && dob) {
            updateData.date_of_birth = dob;
        }

        const { error } = await db
            .from("profiles")
            .update(updateData)
            .eq("id", currentUser.id);

        if (error) {
            setMessage("profileMessage", getFriendlyErrorMessage(error));
            return;
        }

        currentProfile.name = name;
        if (updateData.date_of_birth) {
            currentProfile.date_of_birth = updateData.date_of_birth;
        }
        displayProfile();
        updateDashboard();
        setMessage("profileMessage", "Profile updated successfully!", true);
    } catch (e) {
        setMessage("profileMessage", getFriendlyErrorMessage(e));
    }
});

// ------------------------------------------------------------------------------
// MENU MANAGEMENT & RENDERING (VN-010, VN-032, VN-039, VN-040)
// ------------------------------------------------------------------------------

async function loadMenu() {
    const container = document.getElementById("menu-list");
    if (db) {
        try {
            const { data, error } = await db
                .from("menu_items")
                .select("*")
                .order("sort_order");

            if (error) throw error;

            if (data && data.length > 0) {
                menuItems = data;
                reconcileCart();
                displayMenu();
                return;
            }
        } catch (e) {
            console.error("Failed to load menu from database:", e);
            // VN-010: Display error state with retry button rather than stale hardcoded data
            if (container) {
                container.innerHTML = `
                    <div style="text-align: center; padding: 30px 10px;">
                        <p style="color: #C62828; font-weight: 600;">Unable to load the restaurant menu.</p>
                        <button type="button" class="btn" style="margin-top: 10px;" onclick="loadMenu()">Retry</button>
                    </div>
                `;
            }
            return;
        }
    }

    if (container) {
        container.innerHTML = `<p class="sub" style="text-align:center;">Database connection pending.</p>`;
    }
}

function displayMenu() {
    const container = document.getElementById("menu-list");
    if (!container) return;
    container.innerHTML = "";

    // Filter by category, veg only, and search query
    let filteredItems = menuItems.filter(item => {
        const matchesCategory = selectedCategory === "All" || item.category === selectedCategory;
        const matchesVeg = !vegOnlyFilter || item.is_veg;
        const matchesSearch = !searchQuery || item.name.toLowerCase().includes(searchQuery) || (item.description && item.description.toLowerCase().includes(searchQuery));
        return matchesCategory && matchesVeg && matchesSearch;
    });

    const notice = document.getElementById("alcoholNotice");
    if (notice) notice.hidden = !filteredItems.some(item => item.is_alcohol);

    if (filteredItems.length === 0) {
        const empty = document.createElement("p");
        empty.className = "sub";
        empty.style.textAlign = "center";
        empty.style.padding = "24px 0";
        empty.textContent = "No dishes or drinks match your filter.";
        container.appendChild(empty);
        return;
    }

    filteredItems.forEach(item => {
        const existingItem = cart.find(cartItem => cartItem.id === item.id);
        const quantity = existingItem ? existingItem.quantity : 0;

        const row = document.createElement("div");
        row.className = "menu-row";
        if (!item.available) {
            row.style.opacity = "0.6";
        }

        const details = document.createElement("div");
        details.className = "menu-details";

        const name = document.createElement("h3");
        if (!item.is_alcohol) {
            const dot = document.createElement("span");
            dot.className = "diet-dot " + (item.is_veg ? "veg" : "nonveg");
            dot.setAttribute("role", "img");
            dot.setAttribute("aria-label", item.is_veg ? "Vegetarian" : "Non-vegetarian");
            name.appendChild(dot);
        }
        name.append(item.name);

        if (!item.available) {
            const outOfStockTag = document.createElement("small");
            outOfStockTag.textContent = " (Sold Out)";
            outOfStockTag.style.color = "#C62828";
            outOfStockTag.style.fontWeight = "bold";
            name.appendChild(outOfStockTag);
        }

        const description = document.createElement("p");
        description.textContent = item.description || "";

        const price = document.createElement("strong");
        price.textContent = formatPrice(item.price);

        details.append(name, description, price);

        const controls = document.createElement("div");
        controls.className = "menu-quantity";

        if (!item.available) {
            const disabledBtn = document.createElement("button");
            disabledBtn.className = "add-cart";
            disabledBtn.textContent = "Sold Out";
            disabledBtn.disabled = true;
            disabledBtn.style.opacity = "0.5";
            disabledBtn.style.cursor = "not-allowed";
            controls.appendChild(disabledBtn);
        } else if (quantity === 0) {
            const addButton = document.createElement("button");
            addButton.className = "add-cart";
            addButton.textContent = "Add";
            addButton.setAttribute("aria-label", `Add ${item.name} to cart`);
            addButton.onclick = () => addToCart(item);
            controls.appendChild(addButton);
        } else {
            const minus = document.createElement("button");
            minus.textContent = "−";
            minus.setAttribute("aria-label", `Decrease quantity of ${item.name}`);
            const count = document.createElement("span");
            count.textContent = quantity;
            const plus = document.createElement("button");
            plus.textContent = "+";
            plus.setAttribute("aria-label", `Increase quantity of ${item.name}`);

            minus.onclick = () => changeQuantity(item.id, -1);
            plus.onclick = () => changeQuantity(item.id, 1);

            controls.append(minus, count, plus);
        }

        row.append(details, controls);
        container.appendChild(row);
    });
}

// Category filter
document.querySelectorAll(".category-btn").forEach(button => {
    button.addEventListener("click", () => {
        document.querySelectorAll(".category-btn").forEach(btn => {
            btn.classList.remove("active");
            btn.setAttribute("aria-pressed", "false");
        });
        button.classList.add("active");
        button.setAttribute("aria-pressed", "true");
        selectedCategory = button.dataset.category;
        displayMenu();
    });
});

// Search & Veg filter listeners (VN-040)
const searchInput = document.getElementById("menuSearchInput");
if (searchInput) {
    searchInput.addEventListener("input", event => {
        searchQuery = event.target.value.trim().toLowerCase();
        displayMenu();
    });
}

const vegToggle = document.getElementById("vegOnlyToggle");
if (vegToggle) {
    vegToggle.addEventListener("change", event => {
        vegOnlyFilter = event.target.checked;
        displayMenu();
    });
}

// ------------------------------------------------------------------------------
// CART MANAGEMENT (VN-006, VN-012, VN-036, VN-037)
// ------------------------------------------------------------------------------

function addToCart(item) {
    const existing = cart.find(cartItem => cartItem.id === item.id);
    if (existing) {
        if (existing.quantity >= 20) {
            alert("Maximum quantity limit is 20 per item.");
            return;
        }
        existing.quantity++;
    } else {
        cart.push({
            id: item.id,
            name: item.name,
            price: Number(item.price),
            is_alcohol: Boolean(item.is_alcohol),
            quantity: 1
        });
    }
    saveCart();
    updateCart();
    displayMenu();
}

function changeQuantity(id, change) {
    const item = cart.find(cartItem => cartItem.id === id);
    if (!item) return;

    if (change > 0 && item.quantity >= 20) {
        alert("Maximum quantity limit is 20 per item.");
        return;
    }

    item.quantity += change;
    if (item.quantity <= 0) {
        cart = cart.filter(cartItem => cartItem.id !== id);
    }
    saveCart();
    updateCart();
    displayMenu();
    displayCart();
}

function updateCart() {
    const count = cart.reduce((sum, item) => sum + item.quantity, 0);
    const total = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);

    const cartCountEl = document.getElementById("cartCount");
    const cartTotalEl = document.getElementById("cartTotal");
    const cartPageTotalEl = document.getElementById("cartPageTotal");

    if (cartCountEl) cartCountEl.textContent = count + (count === 1 ? " item" : " items");
    if (cartTotalEl) cartTotalEl.textContent = formatPrice(total);
    if (cartPageTotalEl) cartPageTotalEl.textContent = formatPrice(total);
}

function displayCart() {
    const container = document.getElementById("cartItems");
    if (!container) return;
    container.innerHTML = "";

    if (cart.length === 0) {
        const empty = document.createElement("p");
        empty.className = "sub";
        empty.textContent = "Your cart is empty. Go back to the menu and add something delicious.";
        container.appendChild(empty);
    }

    cart.forEach(item => {
        const row = document.createElement("div");
        row.className = "cart-row";

        const info = document.createElement("div");
        const name = document.createElement("strong");
        name.textContent = item.name;
        const price = document.createElement("p");
        price.textContent = `${formatPrice(item.price)} each`;
        info.append(name, price);

        const controls = document.createElement("div");
        controls.className = "quantity-controls";

        const minus = document.createElement("button");
        minus.textContent = "−";
        minus.setAttribute("aria-label", `Decrease quantity of ${item.name}`);
        const quantity = document.createElement("span");
        quantity.textContent = item.quantity;
        const plus = document.createElement("button");
        plus.textContent = "+";
        plus.setAttribute("aria-label", `Increase quantity of ${item.name}`);

        minus.onclick = () => changeQuantity(item.id, -1);
        plus.onclick = () => changeQuantity(item.id, 1);

        controls.append(minus, quantity, plus);
        row.append(info, controls);
        container.appendChild(row);
    });

    const ageBox = document.getElementById("ageBox");
    if (ageBox) ageBox.hidden = !cart.some(item => item.is_alcohol);

    const clearBtn = document.getElementById("clearCartButton");
    if (clearBtn) clearBtn.hidden = cart.length === 0;

    // Toggle Table Number visibility based on Order Type
    const tableGroup = document.getElementById("tableNumberGroup");
    const dineInRadio = document.querySelector("input[name='orderType'][value='Dine-in']");
    const tableInput = document.getElementById("tableNumber");

    document.querySelectorAll("input[name='orderType']").forEach(radio => {
        radio.onchange = () => {
            if (radio.value === "Dine-in" && radio.checked) {
                if (tableGroup) tableGroup.style.display = "block";
                if (tableInput) tableInput.required = true;
            } else if (radio.value === "Takeaway" && radio.checked) {
                if (tableGroup) tableGroup.style.display = "none";
                if (tableInput) tableInput.required = false;
            }
        };
    });

    if (tableGroup && dineInRadio) {
        tableGroup.style.display = dineInRadio.checked ? "block" : "none";
    }

    updateCart();
}

document.getElementById("clearCartButton").onclick = () => {
    cart = [];
    saveCart();
    updateCart();
    displayMenu();
    displayCart();
};

document.getElementById("viewCartButton").onclick = () => {
    if (!requireLogin()) return;
    displayCart();
    showPage("cart");
};

// ------------------------------------------------------------------------------
// PLACE ORDER (VN-006, VN-011, VN-012)
// ------------------------------------------------------------------------------

document.getElementById("placeOrderButton").onclick = async () => {
    if (!requireLogin()) return;

    if (cart.length === 0) {
        setMessage("cartMessage", "Your cart is empty!");
        return;
    }

    // VN-006: Verify alcohol legal age on both client and database
    const hasAlcohol = cart.some(item => item.is_alcohol);
    if (hasAlcohol) {
        const age = calculateAge(currentProfile?.date_of_birth);
        if (age === null || age < 21) {
            setMessage("cartMessage", "Alcohol can only be ordered by guests aged 21 or over. Please set your Date of Birth in My Profile.");
            return;
        }

        const ageConfirmed = document.getElementById("ageConfirm")?.checked;
        if (!ageConfirmed) {
            setMessage("cartMessage", "Please check the box confirming you are 21 years of age or older.");
            return;
        }
    }

    // VN-012: Order Type and Table Number Validation
    const orderType = document.querySelector("input[name='orderType']:checked")?.value || "Dine-in";
    const tableNumberInput = document.getElementById("tableNumber");
    const tableNumber = tableNumberInput?.value.trim() || "";
    const orderNotes = document.getElementById("orderNotes")?.value.trim() || "";

    if (orderType === "Dine-in" && !tableNumber) {
        setMessage("cartMessage", "Please enter your Table Number for Dine-in orders.");
        tableNumberInput?.focus();
        return;
    }

    if (!db) {
        setMessage("cartMessage", "Database client not connected.");
        return;
    }

    // VN-011: Disable button while awaiting server response
    const placeBtn = document.getElementById("placeOrderButton");
    placeBtn.disabled = true;
    placeBtn.textContent = "Placing order with kitchen...";
    setMessage("cartMessage", "");

    try {
        const payload = cart.map(item => ({
            id: Number(item.id),
            quantity: Number(item.quantity)
        }));

        const { data: orderId, error } = await db.rpc("place_order", {
            p_items: payload,
            p_order_type: orderType,
            p_table_number: tableNumber || null,
            p_notes: orderNotes || null
        });

        if (error) {
            setMessage("cartMessage", getFriendlyErrorMessage(error));
            return;
        }

        // Reset cart on checkout success
        cart = [];
        saveCart();
        updateCart();
        displayMenu();

        if (tableNumberInput) tableNumberInput.value = "";
        const notesInput = document.getElementById("orderNotes");
        if (notesInput) notesInput.value = "";
        if (document.getElementById("ageConfirm")) {
            document.getElementById("ageConfirm").checked = false;
        }

        await displayOrders();
        showPage("orders");
        setMessage("orderMessage", `Order #${orderId} placed successfully! It is now being prepared by the kitchen.`, true);

    } catch (e) {
        setMessage("cartMessage", getFriendlyErrorMessage(e));
    } finally {
        placeBtn.disabled = false;
        placeBtn.textContent = "Place Order";
    }
};

// ------------------------------------------------------------------------------
// MY ORDERS & REALTIME (VN-003, VN-012, VN-020, VN-037)
// ------------------------------------------------------------------------------

async function displayOrders() {
    const container = document.getElementById("orderList");
    if (!container) return;
    container.replaceChildren();

    if (!currentUser) return;

    if (!db) {
        const msg = document.createElement("p");
        msg.textContent = "Connect to Supabase to view live order history.";
        container.appendChild(msg);
        return;
    }

    try {
        // VN-003: Defensive user_id query filter in addition to RLS
        const { data: orders, error } = await db
            .from("orders")
            .select("*, order_items(*)")
            .eq("user_id", currentUser.id)
            .order("created_at", { ascending: false });

        if (error) {
            const errP = document.createElement("p");
            errP.textContent = "Unable to load orders: " + getFriendlyErrorMessage(error);
            container.appendChild(errP);
            return;
        }

        if (!orders || orders.length === 0) {
            const empty = document.createElement("p");
            empty.textContent = "No orders placed yet. Explore our restaurant menu!";
            container.appendChild(empty);
            return;
        }

        orders.forEach(order => {
            const card = document.createElement("div");
            card.className = "order-card";

            const title = document.createElement("strong");
            const typeLabel = order.order_type === "Dine-in"
                ? ` [Dine-in${order.table_number ? ' · ' + order.table_number : ''}]`
                : " [Takeaway]";
            title.textContent = `Order #${order.id}${typeLabel}`;

            const date = document.createElement("p");
            const dateStr = new Date(order.created_at).toLocaleString("en-IN", {
                timeZone: "Asia/Kolkata",
                dateStyle: "medium",
                timeStyle: "short"
            });
            date.textContent = dateStr;

            const items = document.createElement("p");
            const itemsList = order.order_items || [];
            items.textContent = itemsList.map(item => `${item.name} × ${item.quantity}`).join(", ");

            if (order.notes) {
                const notesP = document.createElement("small");
                notesP.style.color = "var(--grey)";
                notesP.style.display = "block";
                notesP.textContent = "Note: " + order.notes;
                items.appendChild(document.createElement("br"));
                items.appendChild(notesP);
            }

            const total = document.createElement("strong");
            total.textContent = "Total: " + formatPrice(order.total) + " (Taxes included)";

            const status = document.createElement("p");
            status.style.fontWeight = "700";
            status.style.marginTop = "6px";
            status.style.color = order.status === "Completed" ? "#2E7D32" : (order.status === "Cancelled" ? "#C62828" : "#805817");
            status.textContent = "Status: " + order.status;

            card.append(title, date, items, total, status);
            container.appendChild(card);
        });

    } catch (e) {
        console.error("Orders fetch exception:", e);
    }
}

// VN-020: Subscribe customer to live order status updates
function subscribeCustomerOrders(userId) {
    if (!db || !userId) return;
    if (customerOrdersChannel) {
        customerOrdersChannel.unsubscribe();
    }

    customerOrdersChannel = db.channel("customer-orders-" + userId)
        .on("postgres_changes", {
            event: "UPDATE",
            schema: "public",
            table: "orders",
            filter: `user_id=eq.${userId}`
        }, payload => {
            if (payload.new) {
                displayOrders();
                setMessage("orderMessage", `Order #${payload.new.id} status updated to: ${payload.new.status}!`, true);
            }
        })
        .subscribe();
}

// ------------------------------------------------------------------------------
// TABLE RESERVATIONS (VN-004, VN-021, VN-041)
// ------------------------------------------------------------------------------

const reservationDate = document.getElementById("reservationDate");
const reservationTime = document.getElementById("reservationTime");
const guestCount = document.getElementById("guestCount");

if (reservationDate) {
    reservationDate.min = todayString();
}

reservationForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!requireLogin()) return;

    const date = reservationDate.value;
    const time = reservationTime.value;
    const guests = parseInt(guestCount.value, 10);
    const phone = document.getElementById("reservationPhone").value.trim();
    const notes = document.getElementById("reservationNotes")?.value.trim() || "";

    setMessage("reservationMessage", "");

    // VN-021: Phone number validation (Indian 10-digit mobile number)
    const phoneRegex = /^(?:\+91)?[6-9]\d{9}$/;
    if (!phoneRegex.test(phone.replace(/[\s-]/g, ""))) {
        setMessage("reservationMessage", "Please enter a valid 10-digit Indian phone number.");
        return;
    }

    if (!date || !time || isNaN(guests)) {
        setMessage("reservationMessage", "Please complete all reservation details.");
        return;
    }

    if (date < todayString()) {
        setMessage("reservationMessage", "Please select today or a future date.");
        return;
    }

    if (time < "11:30" || time > "22:30") {
        setMessage("reservationMessage", "Reservations are available between 11:30 AM and 10:30 PM.");
        return;
    }

    const selectedDateTime = new Date(`${date}T${time}:00`);
    if (selectedDateTime <= getISTDate()) {
        setMessage("reservationMessage", "Please select a future time slot.");
        return;
    }

    if (!db) {
        setMessage("reservationMessage", "Database client not connected.");
        return;
    }

    const reserveBtn = document.getElementById("reserveSubmitBtn");
    reserveBtn.disabled = true;
    reserveBtn.textContent = "Requesting...";

    try {
        // VN-021: Duplicate reservation check for same date & time slot
        const { data: existing } = await db
            .from("reservations")
            .select("id")
            .eq("user_id", currentUser.id)
            .eq("reservation_date", date)
            .eq("reservation_time", time)
            .neq("status", "Cancelled")
            .maybeSingle();

        if (existing) {
            setMessage("reservationMessage", "You already have an active reservation request for this time slot.");
            return;
        }

        const { error } = await db.from("reservations").insert({
            reservation_date: date,
            reservation_time: time,
            guests: guests,
            phone: phone,
            special_requests: notes || null,
            status: "Requested"
        });

        if (error) {
            setMessage("reservationMessage", getFriendlyErrorMessage(error));
            return;
        }

        reservationForm.reset();
        reservationDate.min = todayString();
        await displayReservations();
        setMessage("reservationMessage", "Reservation requested successfully! Our team will confirm it shortly.", true);

    } catch (e) {
        setMessage("reservationMessage", getFriendlyErrorMessage(e));
    } finally {
        reserveBtn.disabled = false;
        reserveBtn.textContent = "Request Reservation";
    }
});

async function displayReservations() {
    const container = document.getElementById("reservationList");
    if (!container) return;
    container.replaceChildren();

    if (!currentUser) return;

    if (!db) {
        const p = document.createElement("p");
        p.className = "sub";
        p.textContent = "Connect to Supabase to view live reservations.";
        container.appendChild(p);
        return;
    }

    try {
        // VN-003: Defensive user_id query filter
        const { data: reservations, error } = await db
            .from("reservations")
            .select("*")
            .eq("user_id", currentUser.id)
            .order("reservation_date", { ascending: false })
            .order("reservation_time", { ascending: false });

        if (error) {
            const errP = document.createElement("p");
            errP.textContent = "Unable to load reservations: " + getFriendlyErrorMessage(error);
            container.appendChild(errP);
            return;
        }

        if (!reservations || reservations.length === 0) {
            const empty = document.createElement("p");
            empty.className = "sub";
            empty.textContent = "No reservations requested yet.";
            container.appendChild(empty);
            return;
        }

        const now = getISTDate();

        reservations.forEach(reservation => {
            const card = document.createElement("div");
            card.className = "reservation-card";

            const title = document.createElement("strong");
            title.textContent = `${reservation.reservation_date} at ${reservation.reservation_time.slice(0, 5)}`;

            const info = document.createElement("p");
            info.textContent = `${reservation.guests} ${reservation.guests === 1 ? "guest" : "guests"} · Status: ${reservation.status}`;

            if (reservation.special_requests) {
                const reqP = document.createElement("small");
                reqP.style.color = "var(--grey)";
                reqP.style.display = "block";
                reqP.textContent = "Requests: " + reservation.special_requests;
                info.appendChild(document.createElement("br"));
                info.appendChild(reqP);
            }

            card.append(title, info);

            // VN-041: Only allow cancelling future active reservations
            const bookingDateTime = new Date(`${reservation.reservation_date}T${reservation.reservation_time}`);
            const isFuture = bookingDateTime > now;

            if (reservation.status !== "Cancelled" && isFuture) {
                const cancelButton = document.createElement("button");
                cancelButton.type = "button";
                cancelButton.className = "text-button";
                cancelButton.textContent = "Cancel Reservation";

                cancelButton.onclick = async () => {
                    if (!confirm("Are you sure you want to cancel this reservation?")) return;

                    const { error: cancelError } = await db
                        .from("reservations")
                        .update({ status: "Cancelled" })
                        .eq("id", reservation.id);

                    if (cancelError) {
                        alert("Could not cancel reservation: " + getFriendlyErrorMessage(cancelError));
                    } else {
                        await displayReservations();
                        setMessage("reservationMessage", "Reservation cancelled successfully.", true);
                    }
                };

                card.appendChild(cancelButton);
            } else if (!isFuture && reservation.status !== "Cancelled") {
                const pastTag = document.createElement("small");
                pastTag.style.color = "var(--grey)";
                pastTag.textContent = "(Completed / Past booking)";
                card.appendChild(pastTag);
            }

            container.appendChild(card);
        });

    } catch (e) {
        console.error("Reservations fetch error:", e);
    }
}

// ------------------------------------------------------------------------------
// INITIALIZATION & SESSION RESTORATION (VN-008, VN-009, VN-028)
// ------------------------------------------------------------------------------

async function init() {
    const signupDob = document.getElementById("signupDob");
    const profileDob = document.getElementById("profileDob");
    if (signupDob) signupDob.max = todayString();
    if (profileDob) profileDob.max = todayString();

    // Check if user reached page via password recovery email link
    const hash = window.location.hash || "";
    if (hash.includes("type=recovery")) {
        isRecoveryMode = true;
        showPage("recovery");
    }

    // Load menu catalog
    await loadMenu();

    if (!db) {
        console.info("Supabase credentials not configured in script.js. Running in demo mode.");
        if (!isRecoveryMode) showPage("login");
        return;
    }

    // VN-008 & VN-009: Stable Auth State Listener without disruptive view resets
    db.auth.onAuthStateChange(async (event, session) => {
        if (isSigningUp) return;

        if (event === "PASSWORD_RECOVERY") {
            isRecoveryMode = true;
            showPage("recovery");
            return;
        }

        // VN-008: Handle background token refresh and user updates without resetting page view
        if (event === "TOKEN_REFRESHED" || event === "USER_UPDATED") {
            if (session && session.user) {
                currentUser = session.user;
                currentProfile = await fetchUserProfile(session.user.id);
                updateDashboard();
            }
            return;
        }

        if (event === "SIGNED_IN") {
            if (isRecoveryMode) return;
            if (currentUser && session?.user?.id === currentUser.id) {
                // Identity did not change; do not jump to account!
                return;
            }
            if (session && session.user) {
                await handleUserLoggedIn(session.user, true);
            }
            return;
        }

        if (event === "SIGNED_OUT") {
            currentUser = null;
            currentProfile = null;
            cart = [];
            if (!isRecoveryMode) showPage("login");
        }
    });

    // Restore existing session on page load
    try {
        const { data: { session } } = await db.auth.getSession();
        if (session && session.user && !isRecoveryMode) {
            // Check session persistence preference
            const rememberMe = localStorage.getItem("varnam_remember_login");
            const sessionActive = sessionStorage.getItem("varnam_session_active");

            // If user did not choose remember and this is a completely new browser session, sign out
            if (!rememberMe && !sessionActive) {
                await db.auth.signOut();
                showPage("login");
                return;
            }

            await handleUserLoggedIn(session.user, false);

            // Restore deep-linked hash page or default to account
            const hashPage = window.location.hash.slice(1);
            if (hashPage && pages[hashPage]) {
                showPage(hashPage, false);
            } else {
                showPage("account", false);
            }
        } else if (!isRecoveryMode) {
            const hashPage = window.location.hash.slice(1);
            if (hashPage === "menu") {
                showPage("menu", false);
            } else {
                showPage("login", false);
            }
        }
    } catch (e) {
        console.warn("Session restore exception:", e);
        if (!isRecoveryMode) showPage("login", false);
    }
}

// Run init on DOMContentLoaded
if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
} else {
    init();
}
