const prisma = require('../db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

async function register(req, res) {
  console.log("BACKEND RECEIVED req.body:", req.body);
  try {
    const { email, password, name, role, divisionId, enrollmentNumber, rollNumber } = req.body;

    if (!email || !password || !name || !role) {
      return res.status(400).json({ error: "Missing required fields" });
    }

    if (role === 'STUDENT') {
      if (!divisionId || !enrollmentNumber || !rollNumber) {
        return res.status(400).json({ error: "Missing student specific fields (divisionId, enrollmentNumber, rollNumber)" });
      }
    } else if (role === 'TEACHER') {
      if (!enrollmentNumber) {
        return res.status(400).json({ error: "Missing teacher specific field (enrollmentNumber)" });
      }
    }

    const existingUser = await prisma.user.findFirst({
      where: {
        OR: [
          { email },
          ...(enrollmentNumber ? [{ enrollmentNumber }] : [])
        ]
      }
    });

    if (existingUser) {
      if (existingUser.email === email) {
        return res.status(400).json({ error: "Email already in use" });
      }
      if (existingUser.enrollmentNumber === enrollmentNumber) {
        return res.status(400).json({ error: "Enrollment number already in use" });
      }
    }

    const passwordHash = await bcrypt.hash(password, 10);

    const prismaDataObject = {
      email,
      passwordHash,
      name,
      role,
      divisionId: role === 'STUDENT' ? divisionId : null,
      enrollmentNumber: enrollmentNumber || null,
      rollNumber: role === 'STUDENT' ? rollNumber : null,
    };
    
    console.log("PRISMA DATA OBJECT:", { ...prismaDataObject });

    const user = await prisma.user.create({
      data: prismaDataObject
    });

    res.status(201).json({ message: "User registered successfully", userId: user.id });
  } catch (error) {
    console.error("Register error:", error);
    res.status(500).json({ error: "Failed to register new user" });
  }
}

async function login(req, res) {
  try {
    const { email, password } = req.body;
    
    if (!email || !password) {
        return res.status(400).json({ error: "Missing email or password" });
    }

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      return res.status(401).json({ error: "Invalid credentials" });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({ error: "Invalid credentials" });
    }

    const token = jwt.sign(
      { 
        id: user.id, 
        role: user.role, 
        divisionId: user.divisionId,
        enrollmentNumber: user.enrollmentNumber,
        rollNumber: user.rollNumber
      },
      process.env.JWT_SECRET,
      { expiresIn: '1d' }
    );

    res.json({ 
      token, 
      user: { 
        id: user.id, 
        name: user.name, 
        role: user.role, 
        divisionId: user.divisionId,
        enrollmentNumber: user.enrollmentNumber,
        rollNumber: user.rollNumber
      } 
    });
  } catch (error) {
    console.error("Login Error:", error);
    res.status(500).json({ error: "Failed to login" });
  }
}

async function getDivisions(req, res) {
  try {
    const divisions = await prisma.division.findMany();
    res.json(divisions);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch divisions" });
  }
}

async function updatePassword(req, res) {
  try {
    const { oldPassword, newPassword } = req.body;
    const userId = req.user.id;

    if (!oldPassword || !newPassword) {
      return res.status(400).json({ error: "Missing old or new password" });
    }

    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      return res.status(404).json({ error: "User not found" });
    }

    const isMatch = await bcrypt.compare(oldPassword, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({ error: "Incorrect old password" });
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);

    await prisma.user.update({
      where: { id: userId },
      data: { passwordHash }
    });

    res.json({ message: "Password updated successfully" });
  } catch (error) {
    console.error("Update Password Error:", error);
    res.status(500).json({ error: "Failed to update password" });
  }
}

module.exports = { register, login, getDivisions, updatePassword };
