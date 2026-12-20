const User = require('../models/User');
exports.create = (data) => User.create(data);
exports.findByEmail = (email) => User.findOne({ email });
exports.findAll = () => User.find();
exports.findById = (id) => User.findById(id);
exports.remove = (id) => User.deleteOne({ _id: id });
