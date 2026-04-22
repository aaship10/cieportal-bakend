const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  console.log('Seeding divisions...');
  
  const divisionNames = [
    'SY1', 'SY2', 'SY3', 'SY4'
    // , 'SY5', 'SY6', 'SY7', 
    // 'SY8', 'SY9', 'SY10', 'SY11', 'SY12', 'SY13'
  ];

  for (const name of divisionNames) {
    await prisma.division.upsert({
      where: { name },
      update: {},
      create: { name }
    });
  }

  console.log('Seeding finished.');
}

main()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
