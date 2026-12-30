delete [SELECT Id FROM Contact WHERE Demo_Key__c LIKE 'NW-%'];
delete [SELECT Id FROM Account WHERE Demo_Key__c LIKE 'NW-%'];
insert new Account(Name = 'Northwind Demo', Demo_Key__c = 'NW-001', Phone = '(415) 555-0100', Industry = 'Technology', BillingCity = 'San Francisco');
