const mongoose = require('mongoose');
const userSchema = new mongoose.Schema({ email: String, passwordHash: String, projects: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Project' }] });
module.exports = mongoose.model('User', userSchema);
